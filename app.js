/* 图纸清洗工作台 前端逻辑 */
"use strict";

const $ = (id) => document.getElementById(id);
/* 图纸里的文字(房间名/图号/比例注记/被清除文字的示例…)原样来自客户的 PDF:
   拼进页面之前一律转义, 图纸里写的任何东西都只能被当成文字显示 */
const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
const api = window.DC_API;   // 引擎接口(本机服务 / 浏览器内运行), 见 api.js

const state = {
  meta: null,          // 上传分析结果
  pageCfg: {},         // index -> {selected, mm_per_pt, scale_label, crop}
  cropTarget: null,    // 当前裁剪的页 index
  report: null,
};

/* 常用比例预设(未识别到比例时可手动选) */
const PRESET_SCALES = [
  { label: '1/4" = 1\'-0" (常见平面)', ratio: 48 },
  { label: '3/16" = 1\'-0"', ratio: 64 },
  { label: '1/8" = 1\'-0"', ratio: 96 },
  { label: '1:50', ratio: 50 },
  { label: '1:100', ratio: 100 },
  { label: '1:200', ratio: 200 },
];
const PAPER_MM_PER_PT = 25.4 / 72;
const ratioToMmPerPt = (r) => r * PAPER_MM_PER_PT;

const TYPE_CHIP = {
  "平面图": "chip-green", "屋顶平面": "chip-teal", "立面图": "chip-orange",
  "剖面图": "chip-purple", "场地图": "chip-blue", "节点大样": "chip-gray",
  "封面/目录": "chip-gray", "未识别": "chip-gray", "扫描图": "chip-red",
};

/* ---------------- 步骤切换 ---------------- */
function gotoStep(n) {
  [1, 2, 3].forEach((i) => {
    $("panel" + i).classList.toggle("hidden", i !== n);
    const el = document.querySelector(`.step[data-step="${i}"]`);
    el.classList.toggle("active", i === n);
    el.classList.toggle("done", i < n);
  });
  window.scrollTo({ top: 0 });
}

/* ---------------- 第1步: 上传 ---------------- */
const dropzone = $("dropzone");
dropzone.addEventListener("click", () => $("fileInput").click());
dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("dragover"); });
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  if (e.dataTransfer.files.length) uploadFile(e.dataTransfer.files[0]);
});
$("fileInput").addEventListener("change", (e) => {
  if (e.target.files.length) uploadFile(e.target.files[0]);
});

async function uploadFile(file) {
  if (!file.name.toLowerCase().endsWith(".pdf")) { alert("请上传 PDF 文件"); return; }
  $("uploadStatus").classList.remove("hidden");
  $("uploadStatusText").textContent = `正在分析「${file.name}」…`;
  try {
    state.meta = await api.upload(file, (text) => { $("uploadStatusText").textContent = text; });
    initPageConfig();
    renderPageGrid();
    gotoStep(2);
  } catch (err) {
    alert("图纸分析失败: " + err.message);
  } finally {
    $("uploadStatus").classList.add("hidden");
    $("fileInput").value = "";
  }
}

/* ---------------- 第2步: 页面配置 ---------------- */
function defaultScaleFor(page) {
  // 引擎给出的默认比例: 尺寸线实测验证过的图注, 或实测值
  if (page.scale_default) {
    return { mm_per_pt: page.scale_default.mm_per_pt, label: page.scale_default.label };
  }
  if (page.scale_options && page.scale_options.length) {
    // 平面图取比值最大的注记(图内大样比例更精细、比值小)
    const best = [...page.scale_options].sort((a, b) => b.ratio - a.ratio)[0];
    return { mm_per_pt: best.mm_per_pt, label: best.label };
  }
  const p = PRESET_SCALES[0];
  return { mm_per_pt: ratioToMmPerPt(p.ratio), label: p.label + "(默认)" };
}

function initPageConfig() {
  state.pageCfg = {};
  state.meta.pages.forEach((p) => {
    const sc = defaultScaleFor(p);
    state.pageCfg[p.index] = {
      selected: !!p.suggest && p.page_type === "平面图",
      mm_per_pt: sc.mm_per_pt,
      scale_label: sc.label,
      crop: null,
    };
  });
  $("fileTitle").textContent = state.meta.filename;
  const planCount = state.meta.pages.filter((p) => p.page_type === "平面图").length;
  $("fileSubtitle").textContent =
    `共 ${state.meta.page_count} 页,识别出平面图 ${planCount} 页(已默认勾选)。` +
    `可点击缩略图设置裁剪框,排除图签/说明区域。`;
}

function scaleOptionsHtml(page, cfg) {
  const opts = [];
  (page.scale_options || []).forEach((o) => {
    opts.push({ label: o.measured ? o.label : `图内注记 ${o.label}`, mm: o.mm_per_pt });
  });
  PRESET_SCALES.forEach((p) => {
    opts.push({ label: p.label, mm: ratioToMmPerPt(p.ratio) });
  });
  let marked = false;
  return opts.map((o) => {
    const sel = !marked && Math.abs(o.mm - cfg.mm_per_pt) < 1e-6;
    if (sel) marked = true;
    return `<option value="${esc(o.mm)}" ${sel ? "selected" : ""}>${esc(o.label)}</option>`;
  }).join("");
}

/* 比例核对的一句话结论(显示在页卡片上) */
function scaleNoteHtml(page) {
  const c = page.scale_check;
  if (!c) return "";
  if (c.status === "verified") {
    return `<div class="pc-note ok">比例已由 ${esc(c.n)} 道尺寸线实测验证</div>`;
  }
  if (c.status === "mismatch") {
    return `<div class="pc-note warn">图注比例 ${esc(c.note || "")} 与 ${esc(c.n)} 道尺寸线的实测不符(图可能被缩印过),已默认按实测</div>`;
  }
  return `<div class="pc-note ok">图上没有比例注记,已按 ${esc(c.n)} 道尺寸线实测</div>`;
}

function renderPageGrid() {
  const grid = $("pageGrid");
  grid.innerHTML = "";
  state.meta.pages.forEach((p) => {
    const cfg = state.pageCfg[p.index];
    const card = document.createElement("div");
    card.className = "page-card" + (cfg.selected ? " selected" : "");
    card.innerHTML = `
      <div class="pc-thumb" title="点击设置裁剪区域">
        <img src="${esc(api.thumbUrl(state.meta.file_id, p.thumb))}" alt="第${p.index + 1}页">
        <input type="checkbox" class="pc-check" ${cfg.selected ? "checked" : ""}>
        <span class="pc-tag chip ${TYPE_CHIP[p.page_type] || "chip-gray"}">${esc(p.page_type)}</span>
        ${cfg.crop ? '<span class="pc-crop-badge">已裁剪</span>' : ""}
      </div>
      <div class="pc-body">
        <div class="pc-title"><span>第 ${p.index + 1} 页</span><span class="sheet">${esc(p.sheet_no || "")}</span></div>
        <div class="pc-row">
          <select class="pc-scale">${scaleOptionsHtml(p, cfg)}</select>
          <button class="btn btn-ghost pc-crop-btn">裁剪</button>
        </div>
        ${scaleNoteHtml(p)}
      </div>`;
    const check = card.querySelector(".pc-check");
    check.addEventListener("change", () => {
      cfg.selected = check.checked;
      card.classList.toggle("selected", check.checked);
    });
    card.querySelector(".pc-scale").addEventListener("change", (e) => {
      cfg.mm_per_pt = parseFloat(e.target.value);
      cfg.scale_label = e.target.selectedOptions[0].textContent;
    });
    card.querySelector(".pc-crop-btn").addEventListener("click", () => openCrop(p));
    card.querySelector(".pc-thumb img").addEventListener("click", () => openCrop(p));
    grid.appendChild(card);
  });
}

$("debrisRange").addEventListener("input", (e) => { $("debrisVal").textContent = e.target.value; });
$("btnReupload").addEventListener("click", () => gotoStep(1));

/* ---------------- 裁剪弹窗 ---------------- */
const cropCanvas = $("cropCanvas");
const cropCtx = cropCanvas.getContext("2d");
let cropImg = null, cropRect = null, dragging = false, dragStart = null;

function openCrop(page) {
  state.cropTarget = page;
  const cfg = state.pageCfg[page.index];
  cropImg = new Image();
  cropImg.onload = () => {
    const maxW = Math.min(900, window.innerWidth - 120);
    const k = Math.min(1, maxW / cropImg.width);
    cropCanvas.width = cropImg.width * k;
    cropCanvas.height = cropImg.height * k;
    // 已有裁剪(pt) -> 画布坐标
    if (cfg.crop) {
      const ptToCanvas = cropCanvas.width / page.width_pt;
      cropRect = {
        x: cfg.crop[0] * ptToCanvas, y: cfg.crop[1] * ptToCanvas,
        w: (cfg.crop[2] - cfg.crop[0]) * ptToCanvas, h: (cfg.crop[3] - cfg.crop[1]) * ptToCanvas,
      };
    } else cropRect = null;
    drawCrop();
    $("cropModal").classList.remove("hidden");
  };
  cropImg.src = api.thumbUrl(state.meta.file_id, page.thumb);
}

function drawCrop() {
  cropCtx.clearRect(0, 0, cropCanvas.width, cropCanvas.height);
  cropCtx.drawImage(cropImg, 0, 0, cropCanvas.width, cropCanvas.height);
  if (cropRect) {
    cropCtx.fillStyle = "rgba(15,23,42,.45)";
    cropCtx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);
    cropCtx.clearRect(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
    cropCtx.drawImage(cropImg,
      cropRect.x / cropCanvas.width * cropImg.width, cropRect.y / cropCanvas.height * cropImg.height,
      cropRect.w / cropCanvas.width * cropImg.width, cropRect.h / cropCanvas.height * cropImg.height,
      cropRect.x, cropRect.y, cropRect.w, cropRect.h);
    cropCtx.strokeStyle = "#2563eb";
    cropCtx.lineWidth = 2;
    cropCtx.strokeRect(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
  }
}

cropCanvas.addEventListener("mousedown", (e) => {
  const r = cropCanvas.getBoundingClientRect();
  dragStart = { x: e.clientX - r.left, y: e.clientY - r.top };
  dragging = true;
  cropRect = { x: dragStart.x, y: dragStart.y, w: 0, h: 0 };
});
cropCanvas.addEventListener("mousemove", (e) => {
  if (!dragging) return;
  const r = cropCanvas.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  cropRect = {
    x: Math.min(dragStart.x, x), y: Math.min(dragStart.y, y),
    w: Math.abs(x - dragStart.x), h: Math.abs(y - dragStart.y),
  };
  drawCrop();
});
window.addEventListener("mouseup", () => { dragging = false; });

$("cropSave").addEventListener("click", () => {
  const page = state.cropTarget;
  const cfg = state.pageCfg[page.index];
  if (cropRect && cropRect.w > 8 && cropRect.h > 8) {
    const canvasToPt = page.width_pt / cropCanvas.width;
    cfg.crop = [
      cropRect.x * canvasToPt, cropRect.y * canvasToPt,
      (cropRect.x + cropRect.w) * canvasToPt, (cropRect.y + cropRect.h) * canvasToPt,
    ];
    cfg.selected = true;
  }
  $("cropModal").classList.add("hidden");
  renderPageGrid();
});
$("cropClear").addEventListener("click", () => {
  state.pageCfg[state.cropTarget.index].crop = null;
  cropRect = null;
  $("cropModal").classList.add("hidden");
  renderPageGrid();
});
$("cropClose").addEventListener("click", () => $("cropModal").classList.add("hidden"));

/* ---------------- 开始清洗 ---------------- */
$("btnClean").addEventListener("click", async () => {
  const pages = state.meta.pages
    .filter((p) => state.pageCfg[p.index].selected)
    .map((p) => {
      const c = state.pageCfg[p.index];
      return { index: p.index, mm_per_pt: c.mm_per_pt, scale_label: c.scale_label, crop: c.crop };
    });
  if (!pages.length) { alert("请至少勾选一页平面图"); return; }
  const rasterSel = state.meta.pages.filter((p) => state.pageCfg[p.index].selected && p.raster);
  if (rasterSel.length && !confirm(
    `第 ${rasterSel.map((p) => p.index + 1).join("、")} 页是扫描件(图片型PDF), ` +
    `暂不支持自动清洗, 该页输出将为空。仍要继续吗?`)) return;
  const btn = $("btnClean");
  btn.disabled = true;
  btn.textContent = "清洗中…";
  try {
    state.report = await api.clean({
      file_id: state.meta.file_id,
      pages,
      debris_mm: parseFloat($("debrisRange").value),
      keep_fill_outline: $("optFill").checked,
      remove_border: $("optBorder").checked,
      mode: document.querySelector('input[name="outMode"]:checked').value,
      prune_appendages: $("optPrune").checked,
      thickness_mode: $("optThick").value,
      keep_door_arcs: $("optArcs").checked,
      wall_fill: $("optFillStyle").value.split("|")[0],
      color_scheme: $("optFillStyle").value.split("|")[1],
    });
    renderResults();
    gotoStep(3);
  } catch (err) {
    alert("清洗失败: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "开始清洗 →";
  }
});

/* ---------------- 结果渲染 ---------------- */
const dl = (job, name) => api.downloadUrl(job, name);
/* 下载链接的属性: 浏览器内运行时地址是 blob, 要显式给出文件名 */
const dlAttrs = (job, name) => `href="${esc(dl(job, name))}" download="${esc(name)}"`;
const fmt = (n) => (n || 0).toLocaleString("zh-CN");
/* "第 10 页 A2.1 · 平面 2/3": 一页里画了几个平面时, 逐个出图 */
const planTitle = (rep) => esc(`第 ${rep.page} 页 ${rep.sheet_no || ""}` +
  (rep.sub_total > 1 ? ` · 平面 ${rep.sub}/${rep.sub_total}` : ""));
const SOURCE_NOTE = {
  all: "图面没有墙图层、墙笔或涂黑可依, 所有线同等对待",
};

function summarizePage(rep) {
  const c = rep.counts;
  const parts = [];
  if (rep.page_dropped_note) parts.push(esc(rep.page_dropped_note));
  if (rep.empty_page_note) parts.push(`<b style="color:#b91c1c">${esc(rep.empty_page_note)}</b>`);
  if (rep.redraw) {
    const rd = rep.redraw;
    if (rd.wall_source) {
      parts.push(`墙体依据: <b>${esc(SOURCE_NOTE[rd.wall_source] || rd.wall_source)}</b>` +
        (rd.wall_pen ? `(墙笔线宽 ${esc(rd.wall_pen)}pt)` : ""));
    }
    if (rd.arcs_total) {
      parts.push(`门开启弧: 原图 <b>${fmt(rd.arcs_total)}</b> 条, 对应到门洞 <b>${fmt(rd.arcs_total - rd.arcs_unmatched)}</b> 条` +
        (rd.arcs_unmatched ? `, <b style="color:#b45309">${fmt(rd.arcs_unmatched)} 条未对应(叠图里红色虚线圈出)</b>` : ""));
    }
    parts.push(`结构重绘: 识别墙段 <b>${fmt(rd.wall_pieces)}</b> 处,合并为 <b>${fmt(rd.rings)}</b> 圈墙体轮廓;` +
      `窗洞 <b>${fmt(rd.windows)}</b> 处(绿色);门洞 <b>${fmt(rd.doors)}</b> 处(橙色);` +
      (rd.openings ? `洞口 <b>${fmt(rd.openings)}</b> 处(紫色虚线框, 没有门的通行口);` : "") +
      (rd.rails ? `矮墙/栏板 <b>${fmt(rd.rails)}</b> 处(青色细线, 阳台/露台的边);` : "") +
      `重建尺寸 <b>${fmt(rd.dims)}</b> 道;` +
      `外包 <b>${fmt(rd.footprint_mm[0])} × ${fmt(rd.footprint_mm[1])} mm</b>`);
    if (rd.enclose_ratio != null) {
      const open = rd.labels_open || [];
      parts.push(`围合: 墙加上画出来的门/窗/洞口, 围出房间 <b>${fmt(rd.rooms)}</b> 个` +
        (rd.nooks ? `(另有壁橱/管井等封闭小空间 ${fmt(rd.nooks)} 个)` : "") +
        `, 共 <b>${esc(rd.room_m2)}㎡</b>, 占建筑外包内室内面积的 <b>${Math.round(rd.enclose_ratio * 100)}%</b>` +
        (rd.labels_total ? `;图上标名的室内房间 <b>${fmt(rd.labels_in)}/${fmt(rd.labels_total)}</b> 已围合` : "") +
        (open.length ? `, <b style="color:#b45309">未围合: ${esc(open.slice(0, 6).join("、"))}</b>` : ""));
    }
    const cl = rd.closure || {};
    const clParts = [["openings", "洞口"], ["doors", "门"], ["windows", "窗"], ["walls", "补墙"]]
      .filter(([k]) => cl[k]).map(([k, name]) => `${name} ${fmt(cl[k])} 处`);
    if (clParts.length) {
      parts.push(`二次加工: 墙头前面空着、原图没有交代的地方, 按建筑常识补上 <b>${clParts.join("、")}</b>` +
        `——叠图里用洋红粗框圈出, 这些是推断, 请过一眼`);
    }
    if (rd.stubs_removed) parts.push(`净化: 删除两端悬空的自由短条 <b>${fmt(rd.stubs_removed)}</b> 段(家具/刻度残段)`);
    if (rd.fixtures_removed) parts.push(`洁具剔除: <b>${fmt(rd.fixtures_removed)}</b> 个洗手台/马桶/浴缸误识墙件已移除`);
    if (rd.overlay) {
      parts.push(`叠图核对: 墙件平均支持率 <b>${(rd.overlay.support_mean * 100).toFixed(0)}%</b>` +
        (rd.overlay.dim_rate != null ? `;标注吻合率 <b>${(rd.overlay.dim_rate * 100).toFixed(0)}%</b>` : ""));
    }
  }
  if (rep.redraw_failed) parts.push(`<b>本页未识别到足够墙体,已回退为几何修复输出</b>`);
  const tb = rep.text_breakdown || {};
  const tbStr = Object.entries(tb).map(([k, v]) => `${esc(k)} ${fmt(v)}`).join("、");
  if (c.text_removed) parts.push(`清除全部文字 <b>${fmt(c.text_removed)}</b> 处(${tbStr})——规则:文字零保留`);
  if (c.image_removed) parts.push(`删除嵌入图片 <b>${fmt(c.image_removed)}</b> 张`);
  if (c.hatch_fill_removed) parts.push(`删除填充图案/涂实 <b>${fmt(c.hatch_fill_removed)}</b> 处——规则:符号与填充零保留`);
  if (c.cloud_removed) parts.push(`剔除修订云线 <b>${fmt(c.cloud_removed)}</b> 处(批注, 不是图纸内容)`);
  if (c.underlay_removed) parts.push(`过滤浅色底纹 <b>${fmt(c.underlay_removed)}</b> 条(黄色高亮/地砖网格/白色线)`);
  if (c.crop_removed) parts.push(`裁剪框外删除 <b>${fmt(c.crop_removed)}</b> 段(图签/说明/大样区域)`);
  if (c.border_removed) parts.push(`剔除图框边线 <b>${fmt(c.border_removed)}</b> 段`);
  if (c.debris_removed) parts.push(`过滤碎线 <b>${fmt(c.debris_removed)}</b> 段(短于阈值,多为填充/文字爆炸产物)`);
  if (c.merged_removed) parts.push(`重线去重+共线合并,消除 <b>${fmt(c.merged_removed)}</b> 段(OVERKILL/JOIN)`);
  if (c.ortho_snapped) parts.push(`正交校正 <b>${fmt(c.ortho_snapped)}</b> 段(±0.5° 假倾斜拉正)`);
  if (c.thick_line_converted) parts.push(`粗线填充还原为中心线 <b>${fmt(c.thick_line_converted)}</b> 条`);
  if (c.solid_fill_outline_kept) parts.push(`保留大块实心填充轮廓 <b>${fmt(c.solid_fill_outline_kept)}</b> 处(疑似墙体涂实)`);
  return parts;
}

function renderResults() {
  const r = state.report;
  // 一页里有几个平面时, r.pages 里这一页会出现几次: 页面级的统计只算一次
  const onePerPage = r.pages.filter((p) => !p.sub || p.sub === 1);
  const totalKept = onePerPage.reduce((s, p) => s + p.kept_segments, 0);
  const totalRaw = onePerPage.reduce((s, p) => s + p.raw_segments, 0);
  const totalText = onePerPage.reduce((s, p) => s + p.counts.text_removed, 0);
  $("resultSummary").textContent =
    `清洗 ${onePerPage.length} 页` +
    (r.pages.length > onePerPage.length ? `(共 ${r.pages.length} 个平面)` : "") +
    `,耗时 ${r.duration_s}s;` +
    `矢量线段 ${fmt(totalRaw)} → ${fmt(totalKept)}(压缩 ${totalRaw ? Math.round((1 - totalKept / totalRaw) * 100) : 0}%),清除文字 ${fmt(totalText)} 处。` +
    `输出 CAD(DWG/DXF) 单位为毫米、1:1。`;

  $("btnZip").href = dl(r.job_id, r.outputs.zip);
  $("btnZip").setAttribute("download", r.outputs.zip);

  const bar = $("dlBar");
  const hasDwg = r.outputs.dwg_files && r.outputs.dwg_files.length;
  const cadList = hasDwg ? r.outputs.dwg_files : r.outputs.dxf_files;
  const cadTag = hasDwg ? "DWG" : "DXF";
  bar.innerHTML = `
    <a class="dl-item" ${dlAttrs(r.job_id, r.outputs.pdf)}>
      <span class="dl-ico pdf">PDF</span>清洗后图纸 (PDF)</a>` +
    cadList.map((f, i) => `
    <a class="dl-item" ${dlAttrs(r.job_id, f)}>
      <span class="dl-ico dxf">${cadTag}</span>${r.pages[i] ? planTitle(r.pages[i]) : esc(f)} (CAD)</a>`).join("") +
    (hasDwg ? "" : `<span class="stat">${api.mode === "wasm" ? "浏览器内运行不含 DWG 转换" : "未检测到 DWG 转换器"}, 已输出 DXF(AutoCAD 可直接另存 DWG)</span>`);

  const list = $("resultList");
  list.innerHTML = "";
  r.pages.forEach((rep, i) => {
    const page = state.meta.pages.find((p) => p.index === rep.page - 1);
    const card = document.createElement("div");
    card.className = "result-card";
    const layers = Object.entries(rep.layers || {}).map(([k, v]) => `${esc(k)} ${fmt(v)}`).join(" · ");
    card.innerHTML = `
      <div class="rc-head">
        <div class="rc-title">${planTitle(rep)}
          <span class="chip ${TYPE_CHIP[rep.page_type] || "chip-gray"}">${esc(rep.page_type)}</span>
        </div>
        <a class="btn btn-primary" ${dlAttrs(r.job_id, rep.dwg || rep.dxf)}>下载${rep.sub_total > 1 ? "本平面" : "本页"} ${rep.dwg ? "DWG" : "DXF"}</a>
      </div>
      <div class="compare">
        <figure><img src="${page ? esc(api.thumbUrl(state.meta.file_id, page.thumb)) : ""}"><figcaption>清洗前(客户原图)</figcaption></figure>
        <figure><img src="${esc(dl(r.job_id, r.outputs.previews[i]))}"><figcaption>清洗后(出图比例 ${esc(rep.plot_scale)})</figcaption></figure>
        ${r.outputs.overlays && r.outputs.overlays[i] ? `
        <figure><img src="${esc(dl(r.job_id, r.outputs.overlays[i]))}">
        <figcaption>叠图核对(绿=有原图依据 · 红=可疑 · 蓝=窗 · 橙=门 · 紫虚线=洞口 · 青=矮墙/栏板 · 洋红粗框=二次加工推断补上的 · 红虚线圈=没对应到门的开启弧)</figcaption></figure>` : ""}
      </div>
      <div class="stat-chips">
        <span class="stat">比例 <b>${esc(rep.scale_label || "—")}</b></span>
        <span class="stat">图幅 <b>${fmt(rep.extent_mm[0])} × ${fmt(rep.extent_mm[1])} mm</b></span>
        <span class="stat">线段 <b>${fmt(rep.raw_segments)} → ${fmt(rep.kept_segments)}</b></span>
        <span class="stat">图层 <b>${layers || "—"}</b></span>
      </div>
      ${auditHtml(rep)}
      <details class="rc-detail">
        <summary>本页清洗明细</summary>
        <div class="rc-detail-body">
          ${summarizePage(rep).map((s) => "· " + s).join("<br>")}
          ${sampleHtml(rep)}
        </div>
      </details>`;
    list.appendChild(card);
  });

  $("manualList").innerHTML = (r.manual_todos || []).map((t) => `<li>${esc(t)}</li>`).join("");
}

function auditHtml(rep) {
  const audit = rep.redraw && rep.redraw.audit;
  if (!audit || !audit.length) return "";
  const icon = { pass: "✓", warn: "!", fail: "✗" };
  const nf = audit.filter((a) => a.level === "fail").length;
  const nw = audit.filter((a) => a.level === "warn").length;
  const badge = nf ? `<span class="chip chip-red">${nf} 项异常</span>`
    : nw ? `<span class="chip chip-orange">${nw} 项提醒</span>`
    : `<span class="chip chip-green">全部通过</span>`;
  const rows = audit.map((a) =>
    `<div class="audit-item ${esc(a.level)}"><span class="a-dot">${icon[a.level] || ""}</span>` +
    `<b>${esc(a.item)}</b><span class="a-detail">${esc(a.detail)}</span></div>`).join("");
  return `<div class="audit-card"><div class="audit-head">二次审查 · 高级平面设计师视角 ${badge}</div>${rows}</div>`;
}

function sampleHtml(rep) {
  const s = rep.text_samples || {};
  const keys = Object.keys(s);
  if (!keys.length) return "";
  const rows = keys.map((k) => `<div class="sample">被清除的${esc(k)}示例: ${s[k].map((x) => `「${esc(x)}」`).join(" ")}</div>`);
  return "<br>" + rows.join("");
}

$("btnBack").addEventListener("click", () => gotoStep(2));

/* ---------------- 图片灯箱预览 ---------------- */
function openLightbox(src) {
  $("lbImg").src = src;
  $("lightbox").classList.remove("hidden");
}
document.addEventListener("click", (e) => {
  const img = e.target.closest(".compare img");
  if (img) openLightbox(img.src);
});
$("lbClose").addEventListener("click", () => $("lightbox").classList.add("hidden"));
$("lightbox").addEventListener("click", (e) => {
  if (e.target.id === "lightbox" || e.target.id === "lbBody") {
    $("lightbox").classList.add("hidden");
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") $("lightbox").classList.add("hidden");
});

/* ---------------- 运行方式 ---------------- */
if (api.mode === "wasm") {
  // 引擎在浏览器里运行: 页面一打开就开始准备, 用户选文件时多半已经就绪
  $("footNote").textContent = "图纸只在你的浏览器里处理,不会上传到任何服务器";
  $("uploadStatus").classList.remove("hidden");
  $("uploadStatusText").textContent = "正在准备清洗引擎…";
  api.warmUp((text) => { $("uploadStatusText").textContent = text; })
    .then(() => {
      if ($("uploadStatusText").textContent.startsWith("正在准备") ||
          $("uploadStatusText").textContent.startsWith("正在加载") ||
          $("uploadStatusText").textContent.startsWith("正在装入")) {
        $("uploadStatus").classList.add("hidden");
      }
    });
} else {
  $("footNote").textContent = "图纸与结果保存在本机";
}
