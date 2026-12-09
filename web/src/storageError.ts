/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The page WebCode shows in the workbench's place when WebPod could not confirm the pod's storage and did not boot it
// (podStorage.ts, isStorageError): nothing was deleted, try again. In the display language (languages.ts).
import { displayLocale } from "./languages";

const REPORT = "https://github.com/webpodjs/webcode/issues/new";

const MESSAGES = {
	en: {
		title: "WebCode could not open this pod's storage",
		body: "The browser's storage for this site did not confirm the files of pod {0}, so WebCode did not open the pod. Nothing was deleted: WebCode did not make a new pod, nor clear this one.",
		advice: "Close WebCode's other tabs and windows, then try again; restarting the browser can help too. If it keeps failing, do not clear this site's data: your files are still in it. Once the pod opens again, keep a copy with Download as Zip (in the Explorer's context menu).",
		retry: "Try again",
		report: "Report a problem",
	},
	"zh-cn": {
		title: "WebCode 无法打开这个 pod 的存储",
		body: "浏览器没有确认 pod {0} 的文件是否完好，因此 WebCode 没有打开这个 pod。没有删除任何数据：WebCode 不会新建 pod，也不会清空这个 pod。",
		advice: "请关闭 WebCode 的其他标签页和窗口后重试；重启浏览器也可能有帮助。如果一直失败，请不要清除本站的数据：你的文件仍在其中。pod 能再次打开后，可以用“下载为 Zip”（资源管理器的右键菜单）保存一份副本。",
		retry: "重试",
		report: "报告问题",
	},
	"zh-tw": {
		title: "WebCode 無法開啟這個 pod 的儲存空間",
		body: "瀏覽器沒有確認 pod {0} 的檔案是否完好，因此 WebCode 沒有開啟這個 pod。沒有刪除任何資料：WebCode 不會新建 pod，也不會清空這個 pod。",
		advice: "請關閉 WebCode 的其他分頁和視窗後重試；重新啟動瀏覽器也可能有幫助。如果一直失敗，請不要清除本網站的資料：你的檔案仍在其中。pod 能再次開啟後，可以用「下載為 Zip」（檔案總管的右鍵選單）保存一份副本。",
		retry: "重試",
		report: "回報問題",
	},
};

/** The page in the workbench's place: the pod was not opened, nothing was deleted, try again. */
export function showStorageError(podId: string, error: unknown): void {
	const locale = displayLocale();
	const m = MESSAGES[locale === "zh-cn" || locale === "zh-tw" ? locale : "en"];
	const page = document.createElement("div");
	page.className = "webcode-storage-error";
	page.setAttribute("role", "alertdialog");
	page.setAttribute("aria-label", m.title);
	page.style.cssText = "position:fixed;inset:0;z-index:100001;display:flex;align-items:center;justify-content:center;background:#1f1f1f;color:#ccc;font:14px/1.5 system-ui,sans-serif";
	const box = document.createElement("div");
	box.style.cssText = "max-width:560px;padding:24px;display:flex;flex-direction:column;gap:12px";
	const title = document.createElement("h1");
	title.style.cssText = "margin:0;font-size:18px;font-weight:600;color:#fff";
	title.textContent = m.title;
	const body = document.createElement("p");
	body.style.margin = "0";
	body.textContent = m.body.replace("{0}", podId);
	const advice = document.createElement("p");
	advice.style.margin = "0";
	advice.textContent = m.advice;
	const details = document.createElement("code");
	details.style.cssText = "font-size:12px;color:#999;overflow-wrap:anywhere";
	details.textContent = String((error as Error)?.message ?? error);
	const actions = document.createElement("div");
	actions.style.cssText = "display:flex;gap:12px;align-items:center";
	const retry = document.createElement("button");
	retry.textContent = m.retry;
	retry.style.cssText = "padding:6px 14px;border:0;border-radius:2px;background:#0e639c;color:#fff;font:inherit;cursor:pointer";
	retry.onclick = () => location.reload();
	const report = document.createElement("a");
	report.href = REPORT;
	report.target = "_blank";
	report.rel = "noopener";
	report.textContent = m.report;
	report.style.color = "#3794ff";
	actions.append(retry, report);
	box.append(title, body, advice, details, actions);
	page.append(box);
	document.body.append(page);
	queueMicrotask(() => retry.focus());
}
