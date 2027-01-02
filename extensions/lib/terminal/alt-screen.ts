/**
 * 从终端字节流增量跟踪是否处于全屏（alternate screen）模式。
 *
 * 只看 CSI `?` 私有模式里的 `47` / `1047` / `1049` 的 set（`h`）/ reset（`l`）；跨 chunk 保存
 * 解析状态，不依赖帧边界。供 `read` 判断是否按 Pi Roam 的语义返回屏幕快照（`screen: true`）。
 */

type State = "ground" | "esc" | "csi" | "str" | "strEsc";

const ALT_MODES = new Set([47, 1047, 1049]);

export class AltScreenTracker {
	private state: State = "ground";
	private params = "";
	private alternate = false;

	/** 当前是否在全屏模式。 */
	get active(): boolean {
		return this.alternate;
	}

	/** 喂入一段原始字节；可在任意字节边界分片调用。 */
	write(bytes: Uint8Array): void {
		for (const byte of bytes) {
			switch (this.state) {
				case "ground":
					if (byte === 0x1b) this.state = "esc";
					break;
				case "esc":
					if (byte === 0x5b) {
						this.params = "";
						this.state = "csi";
					} else if (byte === 0x5d || byte === 0x50 || byte === 0x58 || byte === 0x5e || byte === 0x5f) {
						this.state = "str";
					} else if (byte >= 0x20 && byte <= 0x2f) {
						// intermediate bytes; stay in esc
					} else if (byte === 0x1b) {
						// restart escape
					} else {
						this.state = "ground";
					}
					break;
				case "csi": {
					if (byte === 0x18 || byte === 0x1a) {
						this.state = "ground";
						break;
					}
					if (byte >= 0x40 && byte <= 0x7e) {
						if ((byte === 0x68 || byte === 0x6c) && this.params.startsWith("?")) {
							const values = this.params
								.slice(1)
								.split(";")
								.map((part) => Number.parseInt(part, 10));
							if (values.some((value) => ALT_MODES.has(value))) {
								this.alternate = byte === 0x68;
							}
						}
						this.state = "ground";
						this.params = "";
					} else if (this.params.length < 256) {
						this.params += String.fromCharCode(byte);
					} else {
						this.state = "ground";
						this.params = "";
					}
					break;
				}
				case "str":
					if (byte === 0x07) {
						this.state = "ground";
					} else if (byte === 0x1b) {
						this.state = "strEsc";
					} else if (byte === 0x18 || byte === 0x1a) {
						this.state = "ground";
					}
					break;
				case "strEsc":
					if (byte === 0x5c) {
						this.state = "ground";
					} else if (byte === 0x1b) {
						this.state = "strEsc";
					} else if (byte === 0x07) {
						this.state = "ground";
					} else {
						this.state = "str";
					}
					break;
			}
		}
	}
}
