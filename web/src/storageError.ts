/*---------------------------------------------------------------------------------------------
 *  Copyright (c) WebCode contributors.
 *  Licensed under the Apache License, Version 2.0. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// The page WebCode shows in the workbench's place when WebPod could not confirm the pod's storage and did not boot it
// (podStorage.ts): nothing was deleted, try again. When the pod's metadata log cannot be read (EUCLEAN), no later try
// opens it: the page offers a new pod, and the old one stays as it is (for a recovery tool to come). In the display
// language (languages.ts).
import { isUnreadablePod } from "./podStorage";
import { displayLocale } from "./languages";

const REPORT = "https://github.com/webpodjs/webcode/issues/new";

const MESSAGES = {
	en: {
		title: "WebCode could not open this pod's storage",
		body: "The browser's storage for this site did not confirm the files of pod {0}, so WebCode did not open the pod. Nothing was deleted: WebCode did not make a new pod, nor clear this one.",
		advice: "Close WebCode's other tabs and windows, then try again; restarting the browser can help too. If it keeps failing, do not clear this site's data: your files are still in it. Once the pod opens again, keep a copy with Download as Zip (in the Explorer's context menu).",
		unreadableTitle: "This pod cannot be opened",
		unreadableBody: "WebPod cannot read the metadata log of pod {0}, but its files are there: it did not open the pod, and nothing in it was changed or deleted.",
		unreadableAdvice: "Leave it as it is: a later version may recover it. To go on working, open a new pod; this one stays as it is. Do not clear the browser's data for this site or for {1}: the files of every pod are there, and clearing it deletes them all.",
		newPod: "Open a new pod",
		retry: "Try again",
		report: "Report a problem",
	},
	"zh-cn": {
		title: "WebCode 无法打开这个 pod 的存储",
		body: "浏览器没有确认 pod {0} 的文件是否完好，因此 WebCode 没有打开这个 pod。没有删除任何数据：WebCode 不会新建 pod，也不会清空这个 pod。",
		advice: "请关闭 WebCode 的其他标签页和窗口后重试；重启浏览器也可能有帮助。如果一直失败，请不要清除本站的数据：你的文件仍在其中。pod 能再次打开后，可以用“下载为 Zip”（资源管理器的右键菜单）保存一份副本。",
		unreadableTitle: "这个 pod 无法打开",
		unreadableBody: "WebPod 读不了 pod {0} 的元数据日志，但其中有文件：它没有打开这个 pod，也没有改动或删除其中的任何内容。",
		unreadableAdvice: "请保持原样：以后的版本可能可以恢复它。要继续工作，请打开一个新的 pod；这个 pod 会原样保留。不要清除浏览器中本站或 {1} 的数据：所有 pod 的文件都在那里，清除会把它们全部删除。",
		newPod: "打开新的 pod",
		retry: "重试",
		report: "报告问题",
	},
	"zh-tw": {
		title: "WebCode 無法開啟這個 pod 的儲存空間",
		body: "瀏覽器沒有確認 pod {0} 的檔案是否完好，因此 WebCode 沒有開啟這個 pod。沒有刪除任何資料：WebCode 不會新建 pod，也不會清空這個 pod。",
		advice: "請關閉 WebCode 的其他分頁和視窗後重試；重新啟動瀏覽器也可能有幫助。如果一直失敗，請不要清除本網站的資料：你的檔案仍在其中。pod 能再次開啟後，可以用「下載為 Zip」（檔案總管的右鍵選單）保存一份副本。",
		unreadableTitle: "這個 pod 無法開啟",
		unreadableBody: "WebPod 讀不了 pod {0} 的中繼資料日誌，但其中有檔案：它沒有開啟這個 pod，也沒有變更或刪除其中的任何內容。",
		unreadableAdvice: "請保持原樣：之後的版本可能可以復原它。要繼續工作，請開啟一個新的 pod；這個 pod 會原樣保留。不要清除瀏覽器中本網站或 {1} 的資料：所有 pod 的檔案都在那裡，清除會把它們全部刪除。",
		newPod: "開啟新的 pod",
		retry: "重試",
		report: "回報問題",
	},
};

/**
 * The page in the workbench's place: the pod was not opened, nothing was deleted, try again; or, a pod that no try
 * opens, a new pod (`newPod`: its page's URL). `executionHost`: where the pods' files are (WebPod's execution origin).
 */
export function showStorageError(podId: string, error: unknown, { newPod, executionHost }: { newPod: string; executionHost?: string }): void {
	const locale = displayLocale();
	const m = MESSAGES[locale === "zh-cn" || locale === "zh-tw" ? locale : "en"];
	const unreadable = isUnreadablePod(error);
	const page = document.createElement("div");
	page.className = "webcode-storage-error";
	page.setAttribute("role", "alertdialog");
	page.setAttribute("aria-label", unreadable ? m.unreadableTitle : m.title);
	page.style.cssText = "position:fixed;inset:0;z-index:100001;display:flex;align-items:center;justify-content:center;background:#1f1f1f;color:#ccc;font:14px/1.5 system-ui,sans-serif";
	const box = document.createElement("div");
	box.style.cssText = "max-width:560px;padding:24px;display:flex;flex-direction:column;gap:12px";
	const paragraph = (text: string) => {
		const p = document.createElement("p");
		p.style.margin = "0";
		p.textContent = text;
		return p;
	};
	const title = document.createElement("h1");
	title.style.cssText = "margin:0;font-size:18px;font-weight:600;color:#fff";
	title.textContent = unreadable ? m.unreadableTitle : m.title;
	const details = document.createElement("code");
	details.style.cssText = "font-size:12px;color:#999;overflow-wrap:anywhere";
	details.textContent = String((error as Error)?.message ?? error);
	const actions = document.createElement("div");
	actions.style.cssText = "display:flex;gap:12px;align-items:center;flex-wrap:wrap";
	const button = (label: string, primary: boolean, run: () => void) => {
		const b = document.createElement("button");
		b.textContent = label;
		b.style.cssText = "padding:6px 14px;border-radius:2px;font:inherit;cursor:pointer;" + (primary ? "border:0;background:#0e639c;color:#fff" : "border:1px solid #555;background:none;color:#ccc");
		b.onclick = run;
		actions.append(b);
		return b;
	};
	const first = unreadable ? button(m.newPod, true, () => location.assign(newPod)) : button(m.retry, true, () => location.reload());
	if (unreadable) button(m.retry, false, () => location.reload());
	const report = document.createElement("a");
	report.href = REPORT;
	report.target = "_blank";
	report.rel = "noopener";
	report.textContent = m.report;
	report.style.color = "#3794ff";
	actions.append(report);
	box.append(title, paragraph((unreadable ? m.unreadableBody : m.body).replace("{0}", podId)));
	box.append(paragraph(unreadable ? m.unreadableAdvice.replace("{1}", executionHost ?? location.host) : m.advice));
	box.append(details, actions);
	page.append(box);
	document.body.append(page);
	queueMicrotask(() => first.focus());
}
