/**
 * `/extension-setting` 的设置面板：占据编辑器位置的 dialog（`ctx.ui.custom`），
 * 外观与内置 `/settings` 一致，不用 `ctx.ui.select` / `input` / `editor`，
 * 因此不会上报 OSC 7501 的 blocked 状态。
 *
 * 展示位置：执行 `/extension-setting` 后替换输入框的完整设置列表。
 * 效果（折叠态即全部内容，超长列表滚动）：
 *
 *   ╭──────────────────────────────────────────────────────────────╮
 *   │   Type to search                                             │
 *   │                                                              │
 *   │   pi-bg                              enabled                 │
 *   │   pi-bg · Promote after (seconds)    180                     │
 *   │   pi-bg · HUD                        true                    │
 *   │   ...                                                        │
 *   │                                                              │
 *   │   Type to search · Enter/Space to change · Esc to cancel     │
 *   │   Saved to settings.json · /reload to apply                  │
 *   ╰──────────────────────────────────────────────────────────────╯
 *
 * 颜色：边框 borderMuted；选中行与值由 `getSettingsListTheme()` 决定；
 * 保存/错误状态 dim / error。交互：SettingsList + 内联输入子菜单，Esc 关闭。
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

interface Bound {
	spec: ExtensionSettingSpec;
	field?: ExtensionSettingField;
}

function displayValue(field: ExtensionSettingField | undefined, value: unknown): string {
	if (!field) return value === false ? "disabled" : "enabled";
	return formatExtensionSettingValue(field, value);
}

/** 造出替换编辑器的设置 dialog；扩展只负责注册命令与传数据。 */
export function createExtensionSettingDialog(options: ExtensionSettingDialogOptions): Container {
	return new ExtensionSettingDialog(options);
}

class ExtensionSettingDialog extends Container {
	private readonly list: SettingsList;
	private readonly status: Text;
	private readonly bindings = new Map<string, Bound>();
	private readonly rawValues = new Map<string, unknown>();
	private readonly items: SettingItem[] = [];
	private readonly theme: Theme;
	private readonly tui: TUI;
	private readonly options: ExtensionSettingDialogOptions;

	constructor(options: ExtensionSettingDialogOptions) {
		super();
		this.options = options;
		this.theme = options.theme;
		this.tui = options.tui;

		for (const spec of options.specs) {
			const entry = extensionEntryOf(options.settings, spec.key);
			const enabled = isExtensionEnabledIn(options.settings, spec.key);
			const enabledId = `${spec.key}#enabled`;
			this.bindings.set(enabledId, { spec });
			this.rawValues.set(enabledId, enabled);
			this.items.push({
				id: enabledId,
				label: spec.key,
				currentValue: displayValue(undefined, enabled),
				values: ["enabled", "disabled"],
			});

			for (const field of spec.fields) {
				const id = `${spec.key}#${field.key}`;
				this.bindings.set(id, { spec, field });
				this.rawValues.set(id, entry[field.key]);
				const item: SettingItem = {
					id,
					label: `${spec.key} · ${field.label}`,
					currentValue: displayValue(field, entry[field.key]),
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
					item.submenu = (_currentValue, finish) =>
						this.valueSubmenu(spec, field, id, finish);
				}
				this.items.push(item);
			}
		}

		this.status = new Text(this.theme.fg("dim", STATUS_HINT), 0, 0);
		this.list = new SettingsList(
			this.items,
			Math.min(this.items.length, MAX_VISIBLE),
			getSettingsListTheme(),
			(id, newValue) => this.apply(id, newValue),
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

	private valueSubmenu(
		spec: ExtensionSettingSpec,
		field: ExtensionSettingField,
		id: string,
		done: (value?: string) => void,
	): ValueSubmenu {
		const raw = this.rawValues.get(id);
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
			title: `${spec.key} · ${field.label}`,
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
		const bound = this.bindings.get(id);
		if (!bound) return;

		let value: unknown;
		if (!bound.field) {
			value = newValue === "enabled";
		} else if (bound.field.kind === "boolean") {
			value = newValue === "true";
		} else {
			const parsed = parseExtensionSettingValue(bound.field, newValue);
			if (!parsed.ok) {
				this.setStatus(`  ${parsed.error}`, "error");
				this.revert(id);
				return;
			}
			value = parsed.remove ? undefined : parsed.value;
		}

		const error = this.options.save(bound.spec.key, bound.field?.key ?? "enabled", value);
		if (error) {
			this.setStatus(`  ${error}`, "error");
			this.revert(id);
			return;
		}

		this.rawValues.set(id, value);
		const item = this.items.find((candidate) => candidate.id === id)!;
		item.currentValue = displayValue(bound.field, value);
		this.list.updateValue(id, item.currentValue);
		this.setStatus(STATUS_SAVED, "dim");
	}

	private revert(id: string): void {
		const bound = this.bindings.get(id)!;
		const item = this.items.find((candidate) => candidate.id === id)!;
		item.currentValue = displayValue(bound.field, this.rawValues.get(id));
		this.list.updateValue(id, item.currentValue);
		this.tui.requestRender();
	}

	private setStatus(text: string, tone: "dim" | "error"): void {
		this.status.setText(this.theme.fg(tone, text));
		this.tui.requestRender();
	}

}
