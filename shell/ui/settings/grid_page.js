// SPDX-License-Identifier: GPL-3.0-or-later
// Libadwaita Grid preferences page: Smart Auto-Grouping, custom grid size, sorting, and exclusions.

import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import GioUnix from 'gi://GioUnix';
import Gtk from 'gi://Gtk';
import { dissolve_grid_folders } from '../../grid/folder_sorter.js';
import { AUTO_GROUP_MODES, FOLDER_POSITIONS, SORT_MODES } from '../../../core/ui/settings/gsettings.js';
import { make_combo_row, make_expander_switch_row, make_spin_row, make_switch_row } from './prefs_pages.js';

function make_density_spin(title, subtitle, max, state, get_fn, set_fn) {
    let spin = null;
    const [row, widget] = make_spin_row(title, subtitle, get_fn(), 0, max, 1, (v) => {
        if (state.syncing) return;
        const next = v === 1 ? (get_fn() >= 2 ? 0 : 2) : v;
        if (next !== v && spin) {
            state.syncing = true;
            try { spin.set_value(next); } finally { state.syncing = false; }
        }
        set_fn(next);
    });
    spin = widget;
    return [row, spin];
}

function build_auto_group_group(settings, state) {
    const auto_group = new Adw.PreferencesGroup({
        title: 'Auto-Grouping &amp; Layout',
        description: 'Group loose apps into category folders and customize grid density',
    });
    const ag_exp = make_expander_switch_row(
        'Smart Auto-Grouping',
        'Group loose apps into category folders to prevent overflow pages',
        settings.auto_group_overflow(),
        (on) => { if (!state.syncing) settings.set_auto_group_overflow(on); },
    );
    const [mode_row, mode_combo] = make_combo_row(
        'Auto-Group Strategy', 'Create folders only on page overflow or for all loose apps',
        ['Only on Page Overflow (Default)', 'Always Group All Categorizable Apps'],
        AUTO_GROUP_MODES.indexOf(settings.auto_group_mode()),
        (idx) => {
            if (!state.syncing && idx >= 0 && idx < AUTO_GROUP_MODES.length) {
                settings.set_auto_group_mode(AUTO_GROUP_MODES[idx]);
            }
        },
    );
    const [cap_row, cap_spin] = make_spin_row(
        'Target Icons Per Page', 'Single-page capacity when Columns and Rows are Auto (12–48)',
        settings.max_items_per_page(), 12, 48, 2,
        (v) => { if (!state.syncing) settings.set_max_items_per_page(v); },
    );
    cap_row.sensitive = settings.grid_columns() === 0 && settings.grid_rows() === 0;
    const dissolve_row = new Adw.ActionRow({
        title: 'Unpack Auto-Groups',
        subtitle: 'Dissolve auto-created category folders back into loose App Grid icons',
    });
    const dissolve_btn = new Gtk.Button({ label: 'Unpack', valign: Gtk.Align.CENTER });
    dissolve_btn.connect('clicked', () => {
        try {
            if (settings.auto_group_overflow()) settings.set_auto_group_overflow(false);
            dissolve_grid_folders(null, null, settings);
        } catch (err) { console.error('[grid] Failed to dissolve auto-created folders:', err); }
    });
    dissolve_row.add_suffix(dissolve_btn);
    dissolve_row.activatable_widget = dissolve_btn;
    for (const r of [mode_row, cap_row, dissolve_row]) ag_exp.add_row(r);

    const density_exp = new Adw.ExpanderRow({
        title: 'Custom Grid Size (Advanced)', subtitle: 'Override automatic App Grid columns and rows', expanded: false,
    });
    const [cols_row, cols_spin] = make_density_spin(
        'Grid Columns (0 = Auto)', 'Columns per page (0 = automatic, 2–12)',
        12, state, () => settings.grid_columns(), (v) => settings.set_grid_columns(v),
    );
    const [rows_row, rows_spin] = make_density_spin(
        'Grid Rows (0 = Auto)', 'Rows per page (0 = automatic, 2–8)',
        8, state, () => settings.grid_rows(), (v) => settings.set_grid_rows(v),
    );
    density_exp.add_row(cols_row);
    density_exp.add_row(rows_row);
    auto_group.add(ag_exp);
    auto_group.add(density_exp);
    return [auto_group, { ag_exp, mode_combo, cap_row, cap_spin, cols_spin, rows_spin }];
}

const SORTING_SWITCH_ROWS = Object.freeze([
    Object.freeze({ id: 'sfc_sw', title: 'Sort Folder Contents Alphabetically',
        subtitle: 'Sort applications inside every App Folder alphabetically',
        get: 'sort_folder_contents', set: 'set_sort_folder_contents' }),
    Object.freeze({ id: 'rev_sw', title: 'Reverse Order',
        subtitle: 'Invert the active sort order (Z–A, least used, or oldest first)',
        get: 'reverse_order', set: 'set_reverse_order' }),
    Object.freeze({ id: 'fav_sw', title: 'Show Pinned Favorites in App Grid',
        subtitle: 'Include pinned dock and dash favorites in the App Grid',
        get: 'show_favorite_apps', set: 'set_show_favorite_apps' }),
    Object.freeze({ id: 'rst_sw', title: 'Always Open App Grid on First Page',
        subtitle: 'Reset the App Grid to Page 1 when opened',
        get: 'reset_page_on_open', set: 'set_reset_page_on_open' }),
    Object.freeze({ id: 'uni_sw', title: 'Show Uninstall Option in App Menus',
        subtitle: 'Add Uninstall or Remove Launcher to app right-click menus',
        get: 'show_uninstall_in_menu', set: 'set_show_uninstall_in_menu' }),
]);

function build_sorting_group(settings, state) {
    const sort_group = new Adw.PreferencesGroup({
        title: 'Ordering &amp; Behavior',
        description: 'Configure sort mode, folder placement, and favorites',
    });
    const [sm_row, sm_combo] = make_combo_row(
        'Sort Mode', 'Order top-level apps alphabetically, by usage, or by install time',
        ['Alphabetical', 'Most Used', 'Recently Installed'], SORT_MODES.indexOf(settings.sort_mode()),
        (idx) => { if (!state.syncing && idx >= 0 && idx < SORT_MODES.length) settings.set_sort_mode(SORT_MODES[idx]); },
    );
    const [pos_row, pos_combo] = make_combo_row(
        'Folder Placement', 'Where App Folders appear relative to regular apps',
        ['Alphabetical — Mix Folders & Apps (Default)', 'Start of Grid — Folders First', 'End of Grid — Folders Last'],
        FOLDER_POSITIONS.indexOf(settings.folder_order_position()),
        (idx) => {
            if (!state.syncing && idx >= 0 && idx < FOLDER_POSITIONS.length) {
                settings.set_folder_order_position(FOLDER_POSITIONS[idx]);
            }
        },
    );
    sort_group.add(sm_row);
    sort_group.add(pos_row);
    const widgets = { sm_combo, pos_combo };
    for (const spec of SORTING_SWITCH_ROWS) {
        const [row, sw] = make_switch_row(
            spec.title, spec.subtitle, settings[spec.get](),
            (v) => { if (!state.syncing) settings[spec.set](v); },
        );
        sort_group.add(row);
        widgets[spec.id] = sw;
    }
    return [sort_group, widgets];
}

function resolve_app_label(app_id) {
    try {
        const info = GioUnix.DesktopAppInfo.new(app_id);
        const name = info?.get_display_name?.() || info?.get_name?.();
        if (name) return GLib.markup_escape_text(name, -1);
    } catch (_e) { /* fall back to raw desktop ID */ }
    return GLib.markup_escape_text(app_id, -1);
}

function build_excluded_group(settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Excluded Apps',
        description: 'Apps kept at the top level and excluded from auto-folders',
    });
    let rows = [];
    const sync_visibility = () => {
        group.visible = settings.auto_group_overflow() || settings.excluded_from_auto_group().length > 0;
    };
    const rebuild = () => {
        for (const r of rows) group.remove(r);
        rows = [];
        const excluded = settings.excluded_from_auto_group();
        sync_visibility();
        if (excluded.length === 0) {
            const empty = new Adw.ActionRow({
                title: 'No excluded apps',
                subtitle: 'Right-click an app in the App Grid and select Keep Out of Auto-Folders',
            });
            group.add(empty);
            rows.push(empty);
            return;
        }
        for (const app_id of excluded) {
            const row = new Adw.ActionRow({
                title: resolve_app_label(app_id),
                subtitle: GLib.markup_escape_text(app_id, -1),
            });
            const btn = new Gtk.Button({ label: 'Remove', valign: Gtk.Align.CENTER, css_classes: ['flat'] });
            btn.connect('clicked', () => {
                settings.set_excluded_from_auto_group(settings.excluded_from_auto_group().filter((id) => id !== app_id));
            });
            row.add_suffix(btn);
            group.add(row);
            rows.push(row);
        }
    };
    rebuild();
    return [group, rebuild, sync_visibility];
}

function build_reset_group(settings) {
    const group = new Adw.PreferencesGroup();
    const row = new Adw.ActionRow({
        title: 'Reset to Defaults', subtitle: 'Restore all Grid preferences to their default values',
    });
    const btn = new Gtk.Button({
        label: 'Reset', valign: Gtk.Align.CENTER, css_classes: ['destructive-action', 'pill'],
    });
    btn.connect('clicked', () => settings.reset_defaults());
    row.add_suffix(btn);
    row.activatable_widget = btn;
    group.add(row);
    return group;
}

function wire_grid_sync(ext_settings, settings, signals, widgets, state, rebuild_excluded, sync_excluded_vis) {
    const { ag_exp, mode_combo, cap_row, cap_spin, cols_spin, rows_spin, sm_combo, pos_combo,
        sfc_sw, rev_sw, fav_sw, rst_sw, uni_sw } = widgets;
    const sync_grid = () => {
        if (state.syncing) return;
        state.syncing = true;
        try {
            const ag_on = settings.auto_group_overflow();
            if (ag_exp.enable_expansion !== ag_on) ag_exp.enable_expansion = ag_on;
            if (!ag_on && ag_exp.expanded) ag_exp.expanded = false;
            for (const [sw, fn] of [
                [sfc_sw, 'sort_folder_contents'], [rev_sw, 'reverse_order'],
                [fav_sw, 'show_favorite_apps'], [rst_sw, 'reset_page_on_open'], [uni_sw, 'show_uninstall_in_menu'],
            ]) if (sw.active !== settings[fn]()) sw.active = settings[fn]();
            for (const [sp, fn] of [
                [cap_spin, 'max_items_per_page'], [cols_spin, 'grid_columns'], [rows_spin, 'grid_rows'],
            ]) if (sp.get_value_as_int() !== settings[fn]()) sp.set_value(settings[fn]());
            cap_row.sensitive = settings.grid_columns() === 0 && settings.grid_rows() === 0;
            for (const [cb, vals, fn] of [
                [mode_combo, AUTO_GROUP_MODES, 'auto_group_mode'],
                [sm_combo, SORT_MODES, 'sort_mode'],
                [pos_combo, FOLDER_POSITIONS, 'folder_order_position'],
            ]) {
                const idx = Math.max(0, vals.indexOf(settings[fn]()));
                if (cb.selected !== idx) cb.selected = idx;
            }
            sync_excluded_vis();
        } finally { state.syncing = false; }
    };
    for (const k of [
        'auto-group-overflow', 'auto-group-mode', 'max-items-per-page', 'grid-columns', 'grid-rows',
        'sort-mode', 'folder-order-position', 'sort-folder-contents', 'reverse-order',
        'show-favorite-apps', 'reset-page-on-open', 'show-uninstall-in-menu',
    ]) signals.push([ext_settings, ext_settings.connect(`changed::${k}`, sync_grid)]);
    signals.push([ext_settings, ext_settings.connect('changed::excluded-from-auto-group', rebuild_excluded)]);
}

export function build_grid_and_autogroups_page(ext_settings, settings, signals) {
    const page = new Adw.PreferencesPage({ title: 'Grid', icon_name: 'view-app-grid-symbolic' });
    const state = { syncing: false };
    const [auto_group, auto_widgets] = build_auto_group_group(settings, state);
    const [sort_group, sort_widgets] = build_sorting_group(settings, state);
    const [excl_group, rebuild_excluded, sync_excluded_vis] = build_excluded_group(settings);
    for (const g of [auto_group, sort_group, excl_group, build_reset_group(settings)]) page.add(g);
    wire_grid_sync(ext_settings, settings, signals, { ...auto_widgets, ...sort_widgets },
        state, rebuild_excluded, sync_excluded_vis);
    return page;
}
