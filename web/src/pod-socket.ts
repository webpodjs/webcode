// The workbench's remote connections over the pod: each one is a TCP connection to the server's port through the
// pod's net Worker (pod.net.connect), upgraded by an HTTP request of our own that asks the server for
// skipWebSocketFrames, so that the remote protocol's bytes go as they are, without WebSocket framing on either side
// (VS Code's PersistentProtocol has its own). The page's global WebSocket is left alone.
import type { WebSocketFactory } from "./workbench";

/** A TCP connection, as pod.net.connect gives it. */
export interface PodSocket {
	readonly readable: ReadableStream<Uint8Array>;
	readonly writable: WritableStream<Uint8Array>;
	abort(): void;
}

interface Disposable { dispose(): void }
type Listener<T> = (e: T) => unknown;
/** Event<T> as the workbench takes it: (listener, thisArgs?, disposables?) => IDisposable. */
type Event<T> = (listener: Listener<T>, thisArgs?: unknown, disposables?: Disposable[] | { add(d: Disposable): void }) => Disposable;

class Emitter<T> {
	readonly #listeners = new Set<Listener<T>>();
	readonly event: Event<T> = (listener, thisArgs, disposables) => {
		const l: Listener<T> = thisArgs ? listener.bind(thisArgs) : listener;
		this.#listeners.add(l);
		const d = { dispose: () => void this.#listeners.delete(l) };
		if (Array.isArray(disposables)) disposables.push(d);
		else disposables?.add(d);
		return d;
	};
	fire(e: T): void {
		for (const l of [...this.#listeners]) l(e);
	}
	clear(): void {
		this.#listeners.clear();
	}
}

interface CloseEvent { code: number; reason: string; wasClean: boolean; event: unknown }

const te = new TextEncoder(), td = new TextDecoder();

function headerEnd(b: Uint8Array): number {
	for (let i = 0; i + 3 < b.length; i++) if (b[i] === 13 && b[i + 1] === 10 && b[i + 2] === 13 && b[i + 3] === 10) return i;
	return -1;
}

function websocketKey(): string {
	const b = crypto.getRandomValues(new Uint8Array(16));
	return btoa(String.fromCharCode(...b));
}

/** The workbench's IWebSocket on a pod's TCP connection. */
class PodWebSocket {
	readonly #data = new Emitter<ArrayBuffer>();
	readonly #open = new Emitter<void>();
	readonly #close = new Emitter<CloseEvent | void>();
	readonly #error = new Emitter<unknown>();
	readonly onData = this.#data.event;
	readonly onOpen = this.#open.event;
	readonly onClose = this.#close.event;
	readonly onError = this.#error.event;
	#socket: PodSocket | undefined;
	#writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
	/** What send() got before the upgrade's answer. */
	readonly #pending: Uint8Array[] = [];
	#ready = false;
	#closed = false;

	constructor(connect: () => Promise<PodSocket>, url: string) {
		this.#run(connect, url).catch((e) => this.#fail(e));
	}

	async #run(connect: () => Promise<PodSocket>, url: string): Promise<void> {
		const u = new URL(url);
		const query = u.search.replace(/([?&])skipWebSocketFrames=false(?=&|$)/, "$1skipWebSocketFrames=true");
		const socket = await connect();
		if (this.#closed) {
			socket.abort();
			return;
		}
		this.#socket = socket;
		const writer = (this.#writer = socket.writable.getWriter());
		await writer.write(te.encode(
			"GET " + u.pathname + query + " HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
			"Sec-WebSocket-Key: " + websocketKey() + "\r\nSec-WebSocket-Version: 13\r\n\r\n"));
		const reader = socket.readable.getReader();
		let head = new Uint8Array(0);
		for (;;) {
			const { value, done } = await reader.read();
			if (done) throw new Error("the server closed the connection before it answered the upgrade");
			const merged = new Uint8Array(head.length + value.length);
			merged.set(head);
			merged.set(value, head.length);
			head = merged;
			const end = headerEnd(head);
			if (end < 0) {
				if (head.length > 65536) throw new Error("the upgrade's answer has no end");
				continue;
			}
			const status = td.decode(head.subarray(0, end)).split("\r\n")[0];
			if (!/^HTTP\/1\.1 101 /.test(status)) throw new Error("the server refused the upgrade: " + status);
			for (const d of this.#pending.splice(0)) writer.write(d).catch((e) => this.#fail(e));
			this.#ready = true;
			this.#open.fire();
			const rest = head.subarray(end + 4);
			if (rest.length) this.#data.fire(rest.slice().buffer);
			break;
		}
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			// The workbench wraps each ArrayBuffer whole (VSBuffer.wrap(new Uint8Array(data))).
			this.#data.fire(value.byteOffset === 0 && value.byteLength === value.buffer.byteLength ? (value.buffer as ArrayBuffer) : value.slice().buffer);
		}
		this.#finish({ code: 1000, reason: "", wasClean: true, event: undefined });
	}

	#fail(e: unknown): void {
		if (this.#closed) return;
		this.#error.fire(e);
		this.#finish({ code: 1006, reason: String((e as Error)?.message ?? e), wasClean: false, event: e });
	}

	#finish(e: CloseEvent): void {
		if (this.#closed) return;
		this.#closed = true;
		this.#close.fire(e);
		for (const em of [this.#data, this.#open, this.#close, this.#error] as Emitter<unknown>[]) em.clear();
	}

	send(data: ArrayBuffer | ArrayBufferView): void {
		if (this.#closed) return;
		const view = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
		// A copy: the stream may keep the bytes until they are written, and the caller reuses its buffers.
		const bytes = view.slice();
		if (this.#ready) this.#writer!.write(bytes).catch((e) => this.#fail(e));
		else this.#pending.push(bytes);
	}

	close(): void {
		if (this.#closed) return;
		this.#socket?.abort();
		this.#finish({ code: 1000, reason: "closed", wasClean: true, event: undefined });
	}
}

/**
 * A webSocketFactory whose connections go to the server in the pod. `connect` opens a TCP connection to the
 * server's port, once the pod is up and the server listens; it gets the workbench's label of the connection
 * (`renderer-Management-<token>`, `renderer-ExtensionHost-<token>`...). A failure closes the socket, and the workbench
 * connects again as it does after a network error.
 */
export function createPodWebSocketFactory(connect: (debugLabel: string) => Promise<PodSocket>): WebSocketFactory {
	return { create: (url: string, debugLabel: string) => new PodWebSocket(() => connect(debugLabel), url) };
}
