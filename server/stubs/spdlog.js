'use strict';
// Logging without the native addon: lines appended to the log file, batched.
const fs = require('fs');
const path = require('path');
const LEVELS = ['trace', 'debug', 'info', 'warning', 'error', 'critical', 'off'];
let flushOn = 0;
const pad = (n, w = 2) => String(n).padStart(w, '0');
const stamp = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3);
class Logger {
	constructor(_type, name, filepath, maxFileSize, _maxFiles) {
		this.name = name;
		this.filepath = filepath;
		this.maxFileSize = maxFileSize;
		this.level = 2;
		this.plain = false;
		this.queue = [];
		this.timer = undefined;
		this.size = 0;
	}
	_log(level, message) {
		if (level < this.level) { return; }
		this.queue.push(this.plain ? message + '\n' : stamp(new Date()) + ' [' + LEVELS[level] + '] ' + message + '\n');
		if (level >= flushOn && level >= 4) { this.flush(); } else if (!this.timer) { this.timer = setTimeout(() => this.flush(), 200); }
	}
	trace(m) { this._log(0, m); }
	debug(m) { this._log(1, m); }
	info(m) { this._log(2, m); }
	warn(m) { this._log(3, m); }
	error(m) { this._log(4, m); }
	critical(m) { this._log(5, m); }
	setLevel(level) { this.level = level; }
	getLevel() { return this.level; }
	setPattern(_pattern) { this.plain = false; }
	clearFormatters() { this.plain = true; }
	flush() {
		if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
		if (!this.queue.length) { return; }
		const text = this.queue.join('');
		this.queue = [];
		this.size += text.length;
		if (this.maxFileSize && this.size > this.maxFileSize) {
			this.size = text.length;
			try { fs.renameSync(this.filepath, this.filepath.replace(/(\.log)?$/, '.1$1')); } catch { }
		}
		try { fs.appendFileSync(this.filepath, text); } catch { }
	}
	drop() { this.flush(); }
}
async function createLogger(type, name, filepath, maxFileSize, maxFiles) {
	await fs.promises.mkdir(path.dirname(filepath), { recursive: true });
	return new Logger(type, name, filepath, maxFileSize, maxFiles);
}
exports.version = 11100;
exports.setLevel = () => { };
exports.setFlushOn = (level) => { flushOn = level; };
exports.Logger = Logger;
exports.createRotatingLogger = (name, filepath, maxFileSize, maxFiles) => createLogger('rotating', name, filepath, maxFileSize, maxFiles);
exports.createAsyncRotatingLogger = (name, filepath, maxFileSize, maxFiles) => createLogger('rotating_async', name, filepath, maxFileSize, maxFiles);
