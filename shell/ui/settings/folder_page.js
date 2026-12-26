// SPDX-License-Identifier: GPL-3.0-or-later
// Libadwaita Folders preferences page: popup accent border, icon tinting, and category reference.

import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import { CATEGORY_BUCKETS } from '../../../core/grid/category_catalog.js';
import { format_rgba, parse_rgba, sync_color_across_suite, sync_geometry_across_suite } from './color.js';
import { BORDER_PRESETS, make_combo_row, make_expander_switch_row, make_spin_row, make_switch_row } from './prefs_pages.js';

function match_border_preset(color) {
    return BORDER_PRESETS.findIndex(([, c]) => format_rgba(parse_rgba(c)) === color);
}

function build_color_row(settings, state) {
    const color_row = new Adw.ActionRow({
        title: 'Accent Border Color',
        subtitle: 'Pick a custom RGBA color or choose a preset below',
    });
    const rgba = new Gdk.RGBA();
    if (!rgba.parse(settings.border_color_rgba())) rgba.parse('rgb(255,0,0)');
    const dialog = new Gtk.ColorDialog({ with_alpha: true });
    const color_btn = new Gtk.ColorDialogButton({ dialog, rgba, valign: Gtk.Align.CENTER });
    color_btn.connect('notify::rgba', () => {
        if (!state.syncing) settings.set_border_color_rgba(color_btn.get_rgba().to_string());
    });
    color_row.add_suffix(color_btn);
    color_row.activatable_widget = color_btn;
    return [color_row, color_btn];
}

function build_preset_row(settings, color_btn, state) {
    const preset_labels = [...BORDER_PRESETS.map(([label]) => label), 'Custom Color'];
    const init_idx = match_border_preset(settings.border_color_rgba());
    return make_combo_row(
        'Quick Color Presets',
        'One-click presets matching Tile and Dock styling',
        preset_labels,
        init_idx >= 0 ? init_idx : BORDER_PRESETS.length,
        (idx) => {
            if (!state.syncing && idx >= 0 && idx < BORDER_PRESETS.length) {
                const css_color = BORDER_PRESETS[idx][1];
                settings.set_border_color_rgba(css_color);
                const next_rgba = new Gdk.RGBA();
                if (next_rgba.parse(css_color)) color_btn.set_rgba(next_rgba);
            }
        },
    );
}

function build_suite_sync_row(settings, cleanups) {
    const btn_label = 'Sync Style Across Suite';
    const sync_row = new Adw.ActionRow({
        title: btn_label,
        subtitle: 'Apply border color, width, and corner radius to installed Studio 2201 extensions',
    });
    const sync_btn = new Gtk.Button({ label: btn_label, valign: Gtk.Align.CENTER, css_classes: ['pill'] });
    let reset_id = 0;
    const cancel_timer = () => {
        if (reset_id !== 0) {
            GLib.Source.remove(reset_id);
            reset_id = 0;
            sync_btn.set_label(btn_label);
        }
    };
    sync_btn.connect('clicked', () => {
        cancel_timer();
        const color_count = sync_color_across_suite(settings.border_color_rgba());
        const geom_count = sync_geometry_across_suite(settings.border_width(), settings.border_radius());
        sync_btn.set_label(`Synced (${Math.max(color_count, geom_count)})`);
        reset_id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            reset_id = 0;
            sync_btn.set_label(btn_label);
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(reset_id, '[grid] suite-sync-reset');
    });
    sync_row.connect('unmap', cancel_timer);
    sync_row.connect('destroy', cancel_timer);
    if (Array.isArray(cleanups)) cleanups.push(cancel_timer);
    sync_row.add_suffix(sync_btn);
    sync_row.activatable_widget = sync_btn;
    return sync_row;
}

function build_category_reference_group() {
    const cat_group = new Adw.PreferencesGroup({
        title: 'Category Reference',
        description: 'Freedesktop categories mapped by Smart Auto-Grouping',
    });
    const cat_exp = new Adw.ExpanderRow({
        title: 'Auto-Group Categories',
        subtitle: `${CATEGORY_BUCKETS.length} built-in category folders`,
        expanded: false,
    });
    for (let i = 0; i < CATEGORY_BUCKETS.length; i += 1) {
        const b = CATEGORY_BUCKETS[i];
        const safe_title = b.label.replace(/&/g, '&amp;');
        const row = new Adw.ActionRow({
            title: safe_title,
            subtitle: b.categories.slice(0, 5).join(', '),
        });
        row.add_suffix(new Gtk.Label({
            label: b.grid_id,
            valign: Gtk.Align.CENTER,
            css_classes: ['dimmed', 'monospace'],
        }));
        cat_exp.add_row(row);
    }
    cat_group.add(cat_exp);
    return cat_group;
}

function wire_style_sync(ext_settings, settings, signals, widgets, state) {
    const { border_exp, tint_sw, color_btn, preset_combo, bw_spin, br_spin } = widgets;
    const sync_style = () => {
        if (state.syncing) return;
        state.syncing = true;
        try {
            const show_border = settings.show_folder_border();
            if (border_exp.enable_expansion !== show_border) border_exp.enable_expansion = show_border;
            if (!show_border && border_exp.expanded) border_exp.expanded = false;
            if (tint_sw.active !== settings.tint_folder_icons()) tint_sw.active = settings.tint_folder_icons();
            if (bw_spin.get_value_as_int() !== settings.border_width()) bw_spin.set_value(settings.border_width());
            if (br_spin.get_value_as_int() !== settings.border_radius()) br_spin.set_value(settings.border_radius());
            const next_color = settings.border_color_rgba();
            const next_rgba = new Gdk.RGBA();
            if (next_rgba.parse(next_color) && !color_btn.get_rgba().equal(next_rgba)) color_btn.set_rgba(next_rgba);
            const next_idx = match_border_preset(next_color);
            const target_idx = next_idx >= 0 ? next_idx : BORDER_PRESETS.length;
            if (preset_combo.selected !== target_idx) preset_combo.selected = target_idx;
        } finally {
            state.syncing = false;
        }
    };
    const keys = [
        'show-folder-border', 'tint-folder-icons', 'border-width', 'border-radius', 'border-color-rgba',
    ];
    for (const k of keys) {
        signals.push([ext_settings, ext_settings.connect(`changed::${k}`, sync_style)]);
    }
}

export function build_folder_styling_page(ext_settings, settings, signals, cleanups = null) {
    const page = new Adw.PreferencesPage({ title: 'Folders', icon_name: 'folder-symbolic' });
    const state = { syncing: false };
    const style_group = new Adw.PreferencesGroup({
        title: 'Folder Appearance',
        description: 'Style App Folder icons and popup dialogs to match Tile and Dock',
    });
    const [tint_row, tint_sw] = make_switch_row(
        'Tint Folder Icons',
        'Apply a subtle accent tint to App Folder icons on the grid',
        settings.tint_folder_icons(),
        (v) => { if (!state.syncing) settings.set_tint_folder_icons(v); },
    );
    const border_exp = make_expander_switch_row(
        'Folder Popup Border',
        'Draw an accent border around open App Folder popups',
        settings.show_folder_border(),
        (on) => { if (!state.syncing) settings.set_show_folder_border(on); },
    );
    const [color_row, color_btn] = build_color_row(settings, state);
    const [preset_row, preset_combo] = build_preset_row(settings, color_btn, state);
    const [bw_row, bw_spin] = make_spin_row(
        'Border Width (px)', 'Popup border thickness (0–8 px, default 2 px)',
        settings.border_width(), 0, 8, 1,
        (v) => { if (!state.syncing) settings.set_border_width(v); },
    );
    const [br_row, br_spin] = make_spin_row(
        'Border Corner Radius (px)', 'Popup corner rounding (0–36 px, default 24 px)',
        settings.border_radius(), 0, 36, 2,
        (v) => { if (!state.syncing) settings.set_border_radius(v); },
    );
    const sync_row = build_suite_sync_row(settings, cleanups);

    for (const r of [color_row, preset_row, bw_row, br_row, sync_row]) border_exp.add_row(r);
    style_group.add(tint_row);
    style_group.add(border_exp);
    page.add(style_group);
    page.add(build_category_reference_group());

    wire_style_sync(
        ext_settings, settings, signals,
        { border_exp, tint_sw, color_btn, preset_combo, bw_spin, br_spin }, state,
    );
    return page;
}
