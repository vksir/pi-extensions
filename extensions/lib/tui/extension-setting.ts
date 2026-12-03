/**
 * `/extension-setting` 的设置面板：占据编辑器位置的 dialog（`ctx.ui.custom`），
 * 外观与内置 `/settings` 一致，不用 `ctx.ui.select` / `input` / `editor`，
 * 因此不会上报 OSC 7501 的 blocked 状态。
 *
 * 展示位置：执行 `/extension-setting` 后替换输入框的二级设置列表。
 * 一级是扩展，二级是该扩展的开关与配置项；任何一次修改都立即写 settings.json。
 * 效果（一级列表；二级列表在 Enter 后替换同一块区域）：
 *
 *   ╭──────────────────────────────────────────────────────────────╮
 *   │   Type to search                                             │
 *   │                                                              │
 *   │ → pi-balance                         enabled                 │
 *   │   pi-bg                              enabled                 │
 *   │   ...                                                        │
 *   │                                                              │
 *   │   Type to search · Enter/Space to change · Esc to cancel     │
 *   │   Saved to settings.json · /reload to apply                  │
 *   ╰──────────────────────────────────────────────────────────────╯
 *
 *   二级：
 *   ╭──────────────────────────────────────────────────────────────╮
 *   │ pi-bg                                                        │
 *   │                                                              │
 *   │ → Enabled                            true                    │
 *   │   Promote after (seconds)            180                     │
 *   │   HUD                                true                    │
 *   │                                                              │
 *   │   Enter/Space to change · Esc to cancel                      │
 *   │   Saved to settings.json · /reload to apply                  │
 *   ╰──────────────────────────────────────────────────────────────╯
 *
 * 颜色：边框 borderMuted；选中行与值由 `getSettingsListTheme()` 决定；
 * 保存/错误状态 dim / error。交互：两级 SettingsList + 内联输入子菜单，Esc 逐级返回。
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { DynamicBorder, getSelectListTheme, getSettingsListTheme } from "@earendil-works/pi-coding-agent";
import {
	Container,
	Editor,
	Input,
	SettingsList,
	Spacer,
	Text,
	getKeybindings,
	type SettingItem,
	type TUI,
} from "@earendil-works/pi-tui";
import {
	formatExtensionSettingValue,
	parseExtensionSettingValue,
	type ExtensionSettingField,
	type ExtensionSettingSpec,
} from "../extension-settings.ts";
import { extensionEntryOf, isExtensionEnabledIn } from "../settings.ts";

const MAX_VISIBLE = 10;
const STATUS_HINT = "  Changes save to settings.json · /reload to apply";
const STATUS_SAVED = "  Saved to settings.json · /reload to apply";

type StatusTone = "dim" | "error";
type SetStatus = (text: string, tone: StatusTone) => void;

interface ValueSubmenuOptions {
	tui: TUI;
	theme: Theme;
	title: string;
	value: string;
	placeholder?: string;
	multiline: boolean;
	validate: (text: string) => string | undefined;
	done: (value?: string) => void;
}

/** 单行 Input / 多行 Editor 的内联子菜单；Enter 保存，Esc 返回。 */
class ValueSubmenu extends Container {
	private readonly input: Input | Editor;
	private readonly theme: Theme;
	private readonly multiline: boolean;
	private readonly errorText: Text;
	private readonly validate: (text: string) => string | undefined;
	private readonly done: (value?: string) => void;

	constructor(options: ValueSubmenuOptions) {
		super();
		this.theme = options.theme;
		this.multiline = options.multiline;
		this.validate = options.validate;
		this.done = options.done;

		this.addChild(new Text(options.theme.bold(options.theme.fg("accent", options.title)), 0, 0));
		this.addChild(new Spacer(1));

		if (options.multiline) {
			const editor = new Editor(
				options.tui,
				{
					borderColor: (text) => options.theme.fg("border", text),
					selectList: getSelectListTheme(),
				},
				{ paddingX: 0 },
			);
			editor.setText(options.value);
			editor.focused = true;
			editor.onSubmit = (text) => this.submit(text);
			this.input = editor;
		} else {
			const input = new Input({ placeholder: options.placeholder ?? "" });
			input.setValue(options.value);
			input.handleInput("\x05"); // ctrl+e: 把光标放到已有值末尾
			input.focused = true;
			input.onSubmit = (text) => this.submit(text);
			input.onEscape = () => this.done(undefined);
			this.input = input;
		}

		this.addChild(this.input);
		this.errorText = new Text("", 0, 0);
		this.addChild(this.errorText);
		this.addChild(new Spacer(1));
		this.addChild(
			new Text(
				options.theme.fg(
					"dim",
					options.multiline
						? "  Enter to save · Shift+Enter for a new line · Esc to cancel"
						: "  Enter to save · Esc to cancel",
				),
				0,
				0,
			),
		);
	}

	handleInput(data: string): void {
		// Editor 不处理 Esc；在交给它之前先拦下来，保证所有子菜单的返回键一致。
		if (this.multiline && getKeybindings().matches(data, "tui.select.cancel")) {
			this.done(undefined);
			return;
		}
		this.input.handleInput(data);
	}

	private submit(text: string): void {
		const error = this.validate(text);
		if (error) {
			this.errorText.setText(this.theme.fg("error", `  ${error}`));
			return;
		}
		this.done(text);
	}
}

export interface ExtensionSettingDialogOptions {
	specs: readonly ExtensionSettingSpec[];
	settings: Record<string, unknown>;
	tui: TUI;
	theme: Theme;
	done: () => void;
	/** 写入一项配置；返回错误文案表示失败。 */
	save: (key: string, field: string, value: unknown) => string | undefined;
}

function displayEnabled(value: unknown): string {
	return value === false ? "disabled" : "enabled";
}

/** 造出替换编辑器的设置 dialog；扩展只负责注册命令与传数据。 */
export function createExtensionSettingDialog(options: ExtensionSettingDialogOptions): Container {
	return new ExtensionSettingDialog(options);
}

class ExtensionSettingDialog extends Container {
	private readonly list: SettingsList;
	private readonly status: Text;
	private readonly theme: Theme;
	private readonly tui: TUI;
	private readonly options: ExtensionSettingDialogOptions;

	constructor(options: ExtensionSettingDialogOptions) {
		super();
		this.options = options;
		this.theme = options.theme;
		this.tui = options.tui;

		const items: SettingItem[] = options.specs.map((spec) => ({
			id: spec.key,
			label: spec.key,
			currentValue: displayEnabled(isExtensionEnabledIn(options.settings, spec.key)),
			submenu: (_currentValue, finish) =>
				new ExtensionSubmenu({
					spec,
					settings: options.settings,
					theme: this.theme,
					tui: this.tui,
					save: options.save,
					setStatus: (text, tone) => this.setStatus(text, tone),
					done: finish,
				}),
		}));

		this.status = new Text(this.theme.fg("dim", STATUS_HINT), 0, 0);
		this.list = new SettingsList(
			items,
			Math.min(items.length, MAX_VISIBLE),
			getSettingsListTheme(),
			() => undefined,
			() => options.done(),
			{ enableSearch: true },
		);

		this.addChild(new DynamicBorder((text) => this.theme.fg("borderMuted", text)));
		this.addChild(this.list);
		this.addChild(this.status);
		this.addChild(new DynamicBorder((text) => this.theme.fg("borderMuted", text)));
	}

	handleInput(data: string): void {
		this.list.handleInput(data);
	}

	private setStatus(text: string, tone: StatusTone): void {
		this.status.setText(this.theme.fg(tone, text));
		this.tui.requestRender();
	}
}

interface ExtensionSubmenuOptions {
	spec: ExtensionSettingSpec;
	settings: Record<string, unknown>;
	theme: Theme;
	tui: TUI;
	save: (key: string, field: string, value: unknown) => string | undefined;
	setStatus: SetStatus;
	done: (summary: string) => void;
}

/** 二级列表：一个扩展的 enabled 与所有配置项。修改即写盘。 */
class ExtensionSubmenu extends Container {
	private readonly list: SettingsList;
	private readonly theme: Theme;
	private readonly tui: TUI;
	private readonly options: ExtensionSubmenuOptions;
	private readonly bindings = new Map<string, ExtensionSettingField | null>();
	private readonly rawValues = new Map<string, unknown>();
	private readonly items: SettingItem[] = [];

	constructor(options: ExtensionSubmenuOptions) {
		super();
		this.options = options;
		this.theme = options.theme;
		this.tui = options.tui;
		const source = extensionEntryOf(options.settings, options.spec.key);
		const enabled = isExtensionEnabledIn(options.settings, options.spec.key);

		this.bindings.set("enabled", null);
		this.rawValues.set("enabled", enabled);
		this.items.push({
			id: "enabled",
			label: "Enabled",
			currentValue: enabled ? "true" : "false",
			values: ["true", "false"],
		});

		for (const field of options.spec.fields) {
			this.bindings.set(field.key, field);
			this.rawValues.set(field.key, source[field.key]);
			const item: SettingItem = {
				id: field.key,
				label: field.label,
				currentValue: formatExtensionSettingValue(field, source[field.key]),
			};
			if (field.kind === "boolean") {
				item.values = ["true", "false"];
			} else if (
				field.kind === "number" &&
				field.min !== undefined &&
				field.max !== undefined &&
				field.max - field.min <= 20
			) {
				item.values = Array.from({ length: field.max - field.min + 1 }, (_, index) =>
					String(field.min! + index),
				);
			} else {
				item.submenu = (_currentValue, finish) => this.valueSubmenu(field, finish);
			}
			this.items.push(item);
		}

		this.list = new SettingsList(
			this.items,
			Math.min(this.items.length, MAX_VISIBLE),
			getSettingsListTheme(),
			(id, newValue) => this.apply(id, newValue),
			() => options.done(this.summary()),
			{ enableSearch: false },
		);

		this.addChild(new Text(this.theme.bold(this.theme.fg("accent", options.spec.key)), 0, 0));
		this.addChild(new Spacer(1));
		this.addChild(this.list);
	}

	handleInput(data: string): void {
		this.list.handleInput(data);
	}

	private summary(): string {
		return displayEnabled(this.rawValues.get("enabled"));
	}

	private valueSubmenu(field: ExtensionSettingField, done: (value?: string) => void): ValueSubmenu {
		const raw = this.rawValues.get(field.key);
		const multiline = field.kind === "stringList";
		const value = multiline
			? (Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : []).join("\n")
			: raw === undefined
				? field.defaultValue === undefined
					? ""
					: String(field.defaultValue)
				: String(raw);

		return new ValueSubmenu({
			tui: this.tui,
			theme: this.theme,
			title: field.label,
			value,
			placeholder: field.placeholder,
			multiline,
			validate: (text) => {
				const parsed = parseExtensionSettingValue(field, text);
				return parsed.ok ? undefined : parsed.error;
			},
			done,
		});
	}

	private apply(id: string, newValue: string): void {
		const field = this.bindings.get(id);
		if (field === undefined) return;

		let value: unknown;
		if (field === null) {
			value = newValue === "true";
		} else if (field.kind === "boolean") {
			value = newValue === "true";
		} else {
			const parsed = parseExtensionSettingValue(field, newValue);
			if (!parsed.ok) {
				this.options.setStatus(`  ${parsed.error}`, "error");
				this.revert(id, field);
				return;
			}
			value = parsed.remove ? undefined : parsed.value;
		}

		const error = this.options.save(this.options.spec.key, field?.key ?? "enabled", value);
		if (error) {
			this.options.setStatus(`  ${error}`, "error");
			this.revert(id, field);
			return;
		}

		this.rawValues.set(id, value);
		const item = this.items.find((candidate) => candidate.id === id)!;
		item.currentValue = field === null ? String(value === true) : formatExtensionSettingValue(field, value);
		this.list.updateValue(id, item.currentValue);
		this.options.setStatus(STATUS_SAVED, "dim");
	}

	private revert(id: string, field: ExtensionSettingField | null): void {
		const item = this.items.find((candidate) => candidate.id === id)!;
		const raw = this.rawValues.get(id);
		item.currentValue = field === null ? String(raw === true) : formatExtensionSettingValue(field, raw);
		this.list.updateValue(id, item.currentValue);
		this.tui.requestRender();
	}
}
