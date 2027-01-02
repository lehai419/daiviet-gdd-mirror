import fs from "node:fs/promises";

const token = process.env.NOTION_TOKEN;
const pageId = (process.env.NOTION_PAGE_ID || "").replace(/-/g, "");
const apiVersion = "2022-06-28";
const sourceUrl = "https://www.notion.so/4469bb4e47fb815b9581d9d65517f104";
const tick = String.fromCharCode(96);

if (!token || !pageId) {
	throw new Error("Missing NOTION_TOKEN or NOTION_PAGE_ID. Configure them as GitHub Actions secret/variable.");
}

async function notionGet(path) {
	const response = await fetch("https://api.notion.com/v1/" + path, {
		headers: {
			Authorization: "Bearer " + token,
			"Notion-Version": apiVersion,
			"Content-Type": "application/json"
		}
	});
	if (!response.ok) {
		const body = await response.text();
		throw new Error("Notion API " + response.status + " for " + path + ": " + body.slice(0, 1200));
	}
	return response.json();
}

async function getChildren(blockId) {
	const all = [];
	let cursor = null;
	do {
		const query = new URLSearchParams({ page_size: "100" });
		if (cursor) query.set("start_cursor", cursor);
		const data = await notionGet("blocks/" + blockId + "/children?" + query.toString());
		all.push(...data.results);
		cursor = data.has_more ? data.next_cursor : null;
	} while (cursor);
	return all;
}

function isFilePathText(value) {
	const trimmed = value.trim().toLowerCase();
	const fileExtensions = [".gd", ".tscn", ".tres", ".scn", ".json", ".cfg", ".ini", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".wav", ".ogg", ".mp3"];
	return trimmed.includes("res://") || fileExtensions.some(extension => trimmed.endsWith(extension));
}

function inlineText(items = []) {
	return items.map((item) => {
		let value = item.plain_text || (item.text && item.text.content) || "";
		const annotations = item.annotations || {};
		if (annotations.code) value = tick + value.replaceAll(tick, "\\" + tick) + tick;
		else {
			if (annotations.bold) value = "**" + value + "**";
			if (annotations.italic) value = "*" + value + "*";
			if (annotations.strikethrough) value = "~~" + value + "~~";
			if (annotations.underline) value = "<u>" + value + "</u>";
		}
		// Use explicit Notion links only. The API's computed href can turn plain
		// project filenames (for example CampaignManager.gd) into bogus URLs.
		const href = (item.text && item.text.link && item.text.link.url) || (item.mention && item.mention.url);
		if (href && !isFilePathText(value)) value = "[" + value + "](" + href + ")";
		return value;
	}).join("");
}

function titleFromPage(page) {
	for (const value of Object.values(page.properties || {})) {
		if (value && value.type === "title" && Array.isArray(value.title)) return inlineText(value.title);
	}
	return "Đại Việt: Đế chế và Thời đại";
}

async function renderBlocks(blocks) {
	const output = [];
	for (const block of blocks) {
		const type = block.type;
		const data = block[type] || {};
		const text = inlineText(data.rich_text || data.title || []);
		const listType = type === "bulleted_list_item" ? "bulleted" :
			(type === "numbered_list_item" ? "numbered" : null);
		const previousListType = output.length ? output[output.length - 1].listType : null;
		const orderedListNumber = listType === "numbered" ?
			(previousListType === "numbered" ? output[output.length - 1].orderedListNumber + 1 : 1) : 0;
		let rendered = "";
		switch (type) {
			case "heading_1": rendered = "# " + text; break;
			case "heading_2": rendered = "## " + text; break;
			case "heading_3": rendered = "### " + text; break;
			case "paragraph": rendered = text; break;
			case "bulleted_list_item": rendered = "- " + text; break;
			case "numbered_list_item": rendered = orderedListNumber + ". " + text; break;
			case "quote": rendered = "> " + text; break;
			case "callout": rendered = "> " + ((data.icon && data.icon.emoji) ? data.icon.emoji + " " : "") + text; break;
			case "code": {
				const language = (data.language || "").replace(/[^a-zA-Z0-9_+-]/g, "");
				rendered = tick.repeat(3) + language + "\n" + (data.rich_text || []).map(x => x.plain_text || "").join("") + "\n" + tick.repeat(3);
				break;
			}
			case "divider": rendered = "---"; break;
			case "equation": rendered = "$$" + (data.expression || "") + "$$"; break;
			case "bookmark":
			case "embed":
			case "link_preview": {
				const url = data.url || "";
				rendered = url ? "[" + ((data.caption && data.caption.length) ? inlineText(data.caption) : url) + "](" + url + ")" : "";
				break;
			}
			case "image":
			case "file":
			case "pdf": {
				const caption = (data.caption && data.caption.length) ? inlineText(data.caption) : type;
				rendered = (data.external && data.external.url) ? "[" + caption + "](" + data.external.url + ")" : caption + " (tệp đính kèm Notion)";
				break;
			}
			case "child_page": rendered = "### " + (data.title || "Trang con"); break;
			case "table": {
				const rows = await getChildren(block.id);
				const matrix = rows.filter(row => row.type === "table_row").map(row => (row.table_row.cells || []).map(cell => inlineText(cell).replaceAll("|", "\\|")));
				if (matrix.length) {
					const lines = [];
					lines.push("| " + matrix[0].join(" | ") + " |");
					lines.push("| " + matrix[0].map(() => "---").join(" | ") + " |");
					for (const row of matrix.slice(1)) lines.push("| " + row.join(" | ") + " |");
					rendered = lines.join("\n");
				}
				break;
			}
			case "table_row": rendered = ""; break;
			case "toggle": rendered = "<details><summary>" + text + "</summary>"; break;
			case "synced_block":
			case "column":
			case "column_list":
			case "template":
			case "link_to_page":
			case "table_of_contents":
			case "breadcrumb":
				rendered = "";
				break;
			default: rendered = text || ""; break;
		}
		if (block.has_children && type !== "table") {
			const children = await getChildren(block.id);
			const childText = await renderBlocks(children);
			if (childText) {
				if (type === "toggle") rendered += "\n" + childText + "\n</details>";
				else if (listType) rendered += "\n" + childText.split("\n").map(line => "\t" + line).join("\n");
				else rendered += "\n\n" + childText;
			}
		}
		if (rendered) output.push({ text: rendered, listType, orderedListNumber });
	}
	const lines = [];
	for (let i = 0; i < output.length; i++) {
		if (i > 0) {
			const previous = output[i - 1];
			const current = output[i];
			lines.push(previous.listType && previous.listType === current.listType ? "\n" : "\n\n");
		}
		lines.push(output[i].text);
	}
	return lines.join("");
}

const page = await notionGet("pages/" + pageId);
const blocks = await getChildren(pageId);
const body = await renderBlocks(blocks);
if (!body.trim()) throw new Error("Notion page returned no renderable content; refusing to overwrite index.md.");

const title = titleFromPage(page);
const editedAt = page.last_edited_time || "unknown";
const markdown = [
	"<!-- READ-ONLY MIRROR. Canonical source: Notion. Do not edit this file as the source of truth. -->",
	"",
	"> **Bản mirror chỉ đọc** — Nguồn chuẩn: [GDD 1.3 trên Notion](" + sourceUrl + ").",
	"> Lần chỉnh sửa nội dung gần nhất trên Notion: " + editedAt + ".",
	"> Khi có khác biệt, ưu tiên Notion.",
	"",
	"# " + title,
	"",
	body.trim(),
	""
].join("\n");

await fs.writeFile("index.md", markdown, "utf8");
console.log("Rendered " + blocks.length + " top-level blocks; Notion last_edited_time=" + editedAt);
