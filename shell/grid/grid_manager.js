// SPDX-License-Identifier: GPL-3.0-or-later
// Grid App Grid lifecycle coordinator, InjectionManager patcher, and named timer manager.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import St from 'gi://St';
import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as OverviewControls from 'resource:///org/gnome/shell/ui/overviewControls.js';
import { resolve_page_capacity } from '../../core/grid/auto_grouper.js';
import { handle_app_grid_open } from '../../core/grid/grid_reconciler.js';
import { ExtensionSettings } from '../../core/ui/settings/gsettings.js';
import { AppMenuPatch } from './app_menu_patch.js';
import { apply_auto_grouping_if_needed, sort_all_folders } from './folder_sorter.js';
import { arrays_equal, create_folder_cache } from './folder_store.js';
import { sync_folder_icon_tints, sync_grid_density } from './grid_density.js';
import {
    patch_app_display, populate_mtime_cache, prune_pending_removed,
    reset_grid_after_uninstall, sync_folder_dialogs_style,
} from './grid_redisplay.js';

export class GridManager {
    constructor(extension) {
        this.extension = extension;
        this.ext_settings = extension.getSettings();
        this.settings = new ExtensionSettings(this.ext_settings);
        this._injection_manager = new InjectionManager();
        this._app_system = Shell.AppSystem.get_default();
        this._app_usage = Shell.AppUsage.get_default();
        this._controls = Main.overview._overview.controls;
        this._app_display = this._controls.appDisplay;
        this._shell_settings = global.settings;
        this._folder_settings = this._app_display._folderSettings;
        this._folder_cache = create_folder_cache();
        this._mtime_cache = new Map();
        this._mtime_dirty = true; this._mtime_cancel = null; this._mtime_gen = 0;
        this._last_self_children = null; this._currently_updating = false; this._dirty = true;
        this._reloading_theme = false; this._reorder_timeout_id = 0;
        this._current_style = null; this._app_menu_patch = null; this._pending_removed = new Set();

        try {
            this.load_theme();
            sync_grid_density(this._app_display, this.settings, false);
            patch_app_display(this._injection_manager, this.settings, this._folder_settings,
                () => this._build_sort_ctx(), this._pending_removed);
            this._app_menu_patch = new AppMenuPatch(
                this._injection_manager, this.settings, () => this._mark_dirty(), this._app_display,
                (app_id) => reset_grid_after_uninstall(
                    this._app_display, this.settings, this._pending_removed, app_id, () => this._run_reorder_pass(),
                ),
            );
            this._connect_listeners();
            this.reorder_grid();
        } catch (err) {
            this.destroy();
            throw err;
        }
    }
    _build_sort_ctx(installed = null) {
        if (!this.settings) return null;
        const mode = this.settings.sort_mode();
        if (mode === 'most-used') {
            const usage = this._app_usage;
            return { mode, usage_compare: (a, b) => usage.compare(a, b) };
        }
        if (mode === 'recently-installed') {
            if (this._mtime_dirty) {
                this._mtime_dirty = false;
                this._mtime_cancel?.cancel();
                this._mtime_cancel = new Gio.Cancellable();
                const gen = ++this._mtime_gen;
                const sync_map = populate_mtime_cache(this._app_system, installed, this._mtime_cancel, (fresh_map) => {
                    if (!this.settings || gen !== this._mtime_gen) return;
                    this._mtime_cache = fresh_map;
                    this._mark_dirty();
                });
                if (sync_map) this._mtime_cache = sync_map;
            }
            return { mode, mtime_map: this._mtime_cache };
        }
        return { mode: 'alphabetical' };
    }
    load_theme() {
        this.unload_theme();
        try {
            const file = Gio.File.new_for_path(`${this.extension.path}/ui/stylesheet.css`);
            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            if (theme) {
                theme.load_stylesheet(file);
                this._current_style = file;
            }
        } catch (err) {
            console.error(err);
        }
    }
    unload_theme() {
        if (!this._current_style) return;
        try {
            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            if (theme) theme.unload_stylesheet(this._current_style);
        } catch (err) {
            console.warn('[grid] Failed to unload stylesheet:', err);
        }
        this._current_style = null;
    }
    _mark_dirty() {
        this._dirty = true; this.reorder_grid();
    }
    _connect_listeners() {
        this._shell_settings.connectObject('changed::favorite-apps', () => {
            if (!this.settings?.show_favorite_apps()) this._mark_dirty();
        }, this);
        Main.overview.connectObject('item-drag-end', () => this._mark_dirty(), this);
        this._folder_settings.connectObject('changed::folder-children', () => {
            if (this._currently_updating) return;
            const cur = this._folder_settings.get_strv('folder-children');
            this._folder_cache.prune(cur);
            if (!this._last_self_children || !arrays_equal(cur, this._last_self_children)) this._mark_dirty();
        }, this);
        this._app_system.connectObject('installed-changed', () => {
            this._mtime_dirty = true;
            prune_pending_removed(this._pending_removed, this._app_system);
            this._app_menu_patch?.refresh_all();
            this._mark_dirty();
        }, this);
        const style_keys = new Set(['show-folder-border', 'border-width', 'border-radius', 'border-color-rgba']);
        this.ext_settings.connectObject('changed', (_s, key) => {
            if (key === 'managed-folder-merges') return;
            if (style_keys.has(key)) {
                sync_folder_dialogs_style(this._app_display, this.settings, false);
                if (key === 'border-color-rgba') sync_folder_icon_tints(this._app_display, this.settings, false);
                return;
            }
            if (key === 'tint-folder-icons') { sync_folder_icon_tints(this._app_display, this.settings, false); return; }
            if (key === 'show-uninstall-in-menu') { this._app_menu_patch?.refresh_all(); return; }
            if (key === 'grid-columns' || key === 'grid-rows') sync_grid_density(this._app_display, this.settings, false);
            else if (key === 'excluded-from-auto-group') this._app_menu_patch?.refresh_all();
            this._mark_dirty();
        }, this);
        const theme_ctx = St.ThemeContext.get_for_stage(global.stage);
        theme_ctx.connectObject('changed', () => {
            if (this._reloading_theme) return;
            const theme = theme_ctx.get_theme();
            if (theme && this._current_style &&
                theme.get_custom_stylesheets().some((f) => f.equal(this._current_style))) return;
            this._reloading_theme = true;
            try { this.load_theme(); } finally { this._reloading_theme = false; }
        }, this);
        this._controls._stateAdjustment.connectObject('notify::value', () => {
            if (this._controls._stateAdjustment.gestureInProgress) return;
            if (this._controls._stateAdjustment.value === OverviewControls.ControlsState.APP_GRID) {
                handle_app_grid_open(this, this._app_display, this.settings, () => this.reorder_grid());
            }
        }, this);
    }

    _cancel_reorder_timer() {
        if (this._reorder_timeout_id !== 0) { GLib.Source.remove(this._reorder_timeout_id); this._reorder_timeout_id = 0; }
    }
    _run_reorder_pass() {
        this._cancel_reorder_timer();
        if (!this._app_display || !this.settings) return;
        this._currently_updating = true;
        this._dirty = false;
        this._app_display._grid_suppress_redisplay = true;
        try {
            let installed = null;
            const need_list = this.settings.auto_group_overflow() || this._pending_removed.size > 0;
            if (need_list) {
                installed = this._app_system.get_installed();
                if (this._pending_removed.size > 0) {
                    installed = installed.filter((a) => !this._pending_removed.has(a?.get_id?.()));
                }
            }
            if (this.settings.auto_group_overflow()) {
                const fav_set = this.settings.show_favorite_apps()
                    ? new Set() : new Set(this._shell_settings.get_strv('favorite-apps'));
                const page_cap = resolve_page_capacity(
                    this.settings.max_items_per_page(), this.settings.grid_columns(), this.settings.grid_rows(),
                );
                apply_auto_grouping_if_needed(this._folder_settings, this._app_system, fav_set, page_cap,
                    this.settings.auto_group_mode(), this._folder_cache, this.settings, installed);
            }
            sort_all_folders(this._folder_settings, this._app_system, this.settings.reverse_order(),
                this._folder_cache, installed, this.settings.sort_folder_contents());
            if (this.settings.sort_mode() === 'recently-installed' && this._mtime_dirty) {
                this._build_sort_ctx(installed);
            }
            this._app_display._grid_suppress_redisplay = false;
            this._app_display._redisplay();
        } catch (err) {
            console.error(err);
        } finally {
            if (this._app_display) {
                this._app_display._grid_suppress_redisplay = false;
                delete this._app_display._grid_save_pages_deferred;
            }
            if (this._folder_settings) {
                this._last_self_children = this._folder_settings.get_strv('folder-children');
                this._folder_cache?.prune(this._last_self_children);
            }
            this._currently_updating = false;
        }
    }
    reorder_grid() {
        if (!this._app_display || this._currently_updating) return;
        this._cancel_reorder_timer();
        this._reorder_timeout_id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            this._reorder_timeout_id = 0;
            this._run_reorder_pass();
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._reorder_timeout_id, '[grid] reorder-grid');
    }
    destroy() {
        for (const src of [Main.overview, this._controls._stateAdjustment, this._app_system, this._shell_settings,
            this.ext_settings, this._folder_settings, St.ThemeContext.get_for_stage(global.stage)]) {
            src?.disconnectObject?.(this);
        }
        this._cancel_reorder_timer();
        this._mtime_cancel?.cancel(); this._mtime_cancel = null; this._mtime_gen += 1;
        this._currently_updating = false; this._dirty = false;
        delete this._app_display._grid_suppress_redisplay;
        delete this._app_display._grid_save_pages_deferred;
        for (const f of this._app_display?._folderIcons ?? []) delete f?._grid_preview_sig;
        sync_folder_dialogs_style(this._app_display, this.settings, true);
        sync_folder_icon_tints(this._app_display, this.settings, true);
        sync_grid_density(this._app_display, this.settings, true);
        this._app_menu_patch?.destroy(); this._app_menu_patch = null;
        this._injection_manager.clear();
        try { this._app_display._redisplay(); } catch (err) {
            console.warn('[grid] Failed to redisplay app grid during teardown:', err);
        }
        this.unload_theme();
        this._pending_removed.clear(); this._mtime_cache.clear(); this._folder_cache.clear();
        this.settings.destroy();
        const null_fields = ['_pending_removed', '_mtime_cache', '_mtime_cancel', '_folder_cache', '_last_self_children',
            '_injection_manager', '_app_usage', '_app_system', '_controls', '_app_display', '_shell_settings',
            '_folder_settings', 'settings', 'ext_settings', 'extension'];
        for (const k of null_fields) this[k] = null;
    }
}
