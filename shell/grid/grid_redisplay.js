// SPDX-License-Identifier: GPL-3.0-or-later
// AppDisplay method overrides, InjectionManager patcher, and folder dialog style sync.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import Shell from 'gi://Shell';
import * as AppDisplay from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import { apply_folder_dialog_style, clear_folder_dialog_style } from '../../core/ui/folder_style.js';
import { run_grid_redisplay } from '../../core/grid/grid_reconciler.js';
import { alphabetical_compare, compare_grid_items } from '../../core/grid/grid_sorter.js';
import { sync_folder_icon_tints } from './grid_density.js';

function with_bypassed_is_favorite(favs, fn) {
    if (!favs) return fn();
    const had_own = Object.prototype.hasOwnProperty.call(favs, 'isFavorite');
    const prev_desc = had_own ? Object.getOwnPropertyDescriptor(favs, 'isFavorite') : null;
    Object.defineProperty(favs, 'isFavorite', {
        value: () => false,
        writable: true,
        enumerable: false,
        configurable: true,
    });
    try {
        return fn();
    } finally {
        if (had_own) Object.defineProperty(favs, 'isFavorite', prev_desc);
        else delete favs.isFavorite;
    }
}

function compare_folder_items(item_a, item_b, reverse) {
    const cmp = compare_grid_items(item_a, item_b, 'alphabetical', [], reverse);
    return cmp !== 0 ? cmp : alphabetical_compare(item_a?.id, item_b?.id, reverse);
}

function build_compare_items_override(settings, folder_settings, get_sort_ctx = null) {
    return function grid_compare_items(item_a, item_b) {
        const opts = this._grid_sort_opts;
        const folder_pos = opts ? opts.folder_pos : settings.folder_order_position();
        const reverse = opts ? opts.reverse : settings.reverse_order();
        const sort_ctx = opts?.sort_ctx ?? (typeof get_sort_ctx === 'function' ? get_sort_ctx() : null);
        const folder_ids = this._grid_folder_set instanceof Set
            ? this._grid_folder_set
            : folder_settings.get_strv('folder-children');
        return compare_grid_items(item_a, item_b, folder_pos, folder_ids, reverse, sort_ctx);
    };
}

function is_desktop_still_installed(app_id) {
    if (!app_id) return false;
    try {
        return Boolean(GioUnix.DesktopAppInfo.new(app_id));
    } catch (_e) {
        return false;
    }
}

function filter_pending_removed(view, items, pending_removed) {
    if (!pending_removed?.size || !Array.isArray(items)) return items;
    return items.filter((ic) => {
        if (!pending_removed.has(ic?.id)) return true;
        if (view?._items?.get(ic.id) !== ic) ic.destroy?.();
        return false;
    });
}

function build_load_apps_override(original_load_apps, settings, pending_removed = null) {
    return function grid_load_apps() {
        const items = settings.show_favorite_apps()
            ? with_bypassed_is_favorite(this._appFavorites, () => original_load_apps.call(this))
            : original_load_apps.call(this);
        return filter_pending_removed(this, items, pending_removed);
    };
}

function folder_load_apps_override(original_load_apps, settings, pending_removed = null) {
    return function grid_folder_load_apps() {
        const raw = settings.show_favorite_apps()
            ? with_bypassed_is_favorite(this._appFavorites, () => original_load_apps.call(this))
            : original_load_apps.call(this);
        const items = filter_pending_removed(this, raw, pending_removed);
        const filtered = Array.isArray(raw) && Array.isArray(items) && items.length !== raw.length;
        if (settings.sort_folder_contents() && Array.isArray(items)) {
            const reverse = settings.reverse_order();
            items.sort((a, b) => compare_folder_items(a, b, reverse));
            this._apps = items.map((ic) => ic.app);
        } else if (filtered) {
            this._apps = items.map((ic) => ic.app);
        }
        return items;
    };
}

function is_grid_owned_source(view, source) {
    if (!source) return false;
    if (view._items?.get(source.id) === source) return true;
    if (view._currentDialog?._view?._items?.get(source.id) === source) return true;
    if (Array.isArray(view._folderIcons) &&
        view._folderIcons.some((f) => f?.view?._items?.get(source.id) === source)) return true;
    for (let p = source.get_parent?.(); p; p = p.get_parent?.()) {
        if (p instanceof AppDisplay.FolderView) return true;
    }
    return false;
}

function bypass_fav_for_owned(original_fn, settings, src_idx) {
    return function (...args) {
        if (settings.show_favorite_apps() && is_grid_owned_source(this, args[src_idx])) {
            return with_bypassed_is_favorite(this._appFavorites, () => original_fn.apply(this, args));
        }
        return original_fn.apply(this, args);
    };
}

function save_pages_override(original_save_pages) {
    return function grid_save_pages(...args) {
        if (this._grid_suppress_redisplay || this._grid_redisplaying) {
            this._grid_save_pages_deferred = true;
            return;
        }
        return original_save_pages.call(this, ...args);
    };
}

function refresh_app_info_list(view, settings) {
    const bypass = Boolean(settings?.show_favorite_apps?.());
    const favs = view._appFavorites;
    const pc = view._parentalControlsManager;
    view._appInfoList = Shell.AppSystem.get_default().get_installed().filter((app_info) => {
        try { app_info.get_id(); } catch (_e) { return false; }
        return (bypass || !favs?.isFavorite?.(app_info.get_id())) &&
            (pc ? pc.shouldShowApp(app_info) : app_info.should_show());
    });
}

function build_redisplay_override(settings, folder_settings = null, get_sort_ctx = null) {
    return function grid_redisplay() {
        if (this?._grid && !this._grid_suppress_redisplay && !this._grid_redisplaying) {
            refresh_app_info_list(this, settings);
        }
        run_grid_redisplay(this, settings, folder_settings, apply_folder_dialog_style,
            get_sort_ctx, sync_folder_icon_tints);
    };
}

function add_folder_dialog_override(original_add_folder_dialog, settings) {
    return function grid_add_folder_dialog(dialog) {
        original_add_folder_dialog.call(this, dialog);
        apply_folder_dialog_style(dialog, settings);
    };
}

export function patch_app_display(
    injection_manager, settings, folder_settings, get_sort_ctx = null, pending_removed = null,
) {
    const app_proto = AppDisplay.AppDisplay.prototype;
    const fld_proto = AppDisplay.FolderView.prototype;
    const patches = [
        [app_proto, '_compareItems', () => build_compare_items_override(settings, folder_settings, get_sort_ctx)],
        [app_proto, '_loadApps', (orig) => build_load_apps_override(orig, settings, pending_removed)],
        [app_proto, '_onDragBegin', (orig) => bypass_fav_for_owned(orig, settings, 1)],
        [app_proto, 'acceptDrop', (orig) => bypass_fav_for_owned(orig, settings, 0)],
        [app_proto, '_savePages', (orig) => save_pages_override(orig)],
        [app_proto, '_redisplay', () => build_redisplay_override(settings, folder_settings, get_sort_ctx)],
        [app_proto, 'addFolderDialog', (orig) => add_folder_dialog_override(orig, settings)],
        [fld_proto, '_loadApps', (orig) => folder_load_apps_override(orig, settings, pending_removed)],
    ];
    for (const [proto, method, factory] of patches) {
        if (typeof proto[method] === 'function') injection_manager.overrideMethod(proto, method, factory);
    }
}

export function prune_pending_removed(pending_removed, app_system) {
    if (!pending_removed?.size) return;
    for (const id of [...pending_removed]) {
        if (!app_system?.lookup_app(id) || is_desktop_still_installed(id)) pending_removed.delete(id);
    }
}

export function reset_grid_after_uninstall(app_display, settings, pending_removed, app_id, run_reorder) {
    app_display?._currentDialog?.popdown?.();
    const still_here = is_desktop_still_installed(app_id);
    if (app_id && !still_here) {
        pending_removed?.add(app_id);
        const excl = settings?.excluded_from_auto_group?.() ?? [];
        if (excl.includes(app_id)) settings.set_excluded_from_auto_group(excl.filter((id) => id !== app_id));
        const favs = AppFavorites.getAppFavorites();
        if (favs?.isFavorite(app_id)) favs.removeFavorite(app_id);
    }
    app_display?.goToPage?.(0, false);
    run_reorder?.();
    return still_here;
}

export function populate_mtime_cache(app_system, installed = null, cancellable = null, on_done = null) {
    const next_map = new Map();
    const apps = installed ?? app_system.get_installed();
    const targets = [];
    for (let i = 0; i < apps.length; i += 1) {
        const info = apps[i];
        try {
            const id = typeof info?.get_id === 'function' ? info.get_id() : '';
            const path = typeof info?.get_filename === 'function' ? info.get_filename() : '';
            if (id && path) targets.push({ id, file: Gio.File.new_for_path(path) });
        } catch (_e) { /* skip unreadable entries */ }
    }
    if (targets.length === 0) return next_map;
    let pending = targets.length;
    for (const { id, file } of targets) {
        file.query_info_async('time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable,
            (_f, res) => {
                if (cancellable?.is_cancelled()) return;
                try {
                    const dt = file.query_info_finish(res).get_modification_date_time();
                    next_map.set(id, dt ? dt.to_unix() : 0);
                } catch (err) {
                    if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) return;
                    next_map.set(id, 0);
                }
                pending -= 1;
                if (pending === 0 && !cancellable?.is_cancelled()) on_done?.(next_map);
            });
    }
    return null;
}

export function sync_folder_dialogs_style(app_display, settings, clear = false) {
    const seen = new Set();
    const sync_dlg = (dlg) => {
        if (!dlg || seen.has(dlg)) return;
        seen.add(dlg);
        if (clear) clear_folder_dialog_style(dlg);
        else apply_folder_dialog_style(dlg, settings);
    };
    const folder_icons = app_display?._folderIcons;
    if (Array.isArray(folder_icons)) {
        for (let i = 0; i < folder_icons.length; i += 1) sync_dlg(folder_icons[i]?._dialog);
    }
    sync_dlg(app_display?._currentDialog);
}
