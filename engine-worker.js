/* 清洗引擎的浏览器内运行环境(公开页用)。
 * 在 Web Worker 里启动 Pyodide(WebAssembly 版 Python), 装入与本地工作台同一份引擎,
 * 图纸全程只在这个浏览器里处理, 不会发送到任何服务器。 */
"use strict";

const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v0.28.3/full/";
let ready = null;   // 引擎装好后的 Promise
let py = null;
let lastUpload = null;    // 最近一次选的图纸 {name, bytes}: 引擎重启之后自动装回去, 用户不用重新上传
let needRestore = false;  // 引擎刚因为出错重启过, 图纸还没装回去

function post(id, type, extra) {
  self.postMessage({ id, type, ...extra });
}

async function boot(id) {
  post(id, "status", { text: "正在准备清洗引擎(首次打开需要下载约 30MB, 之后会缓存)…" });
  importScripts(PYODIDE + "pyodide.js");
  py = await loadPyodide({ indexURL: PYODIDE });
  post(id, "status", { text: "正在加载 PDF 与几何计算组件…" });
  await py.loadPackage(["numpy", "shapely", "pymupdf", "pyparsing", "typing-extensions", "fonttools"]);
  post(id, "status", { text: "正在装入清洗引擎…" });
  const res = await fetch("engine.zip" + self.location.search);   // 带上打包版本号, 不吃旧缓存
  if (!res.ok) throw new Error("清洗引擎文件下载失败");
  py.unpackArchive(await res.arrayBuffer(), "zip", { extractDir: "/engine" });
  py.runPython(`
import sys, json
sys.path.insert(0, "/engine")
import service
bench = service.Workbench("/data")

def dc_upload(name):
    with open("/tmp/upload.pdf", "rb") as f:
        data = f.read()
    return json.dumps(bench.upload(data, name), ensure_ascii=False)

def dc_clean(payload):
    return json.dumps(bench.clean(json.loads(payload)), ensure_ascii=False)
`);
}

function ensureReady(id) {
  if (!ready) {
    ready = boot(id).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

/* 浏览器里的几何库(GEOS)遇到个别图纸会直接出错退出, 连带整个 Python 运行环境一起没了。
 * 这种情况下旧的引擎不能再用: 丢掉它, 下一次操作时重新启动一个 */
function isFatal(err) {
  return !!(err && err.pyodide_fatal_error);
}
const FATAL_NOTE = "这一步在浏览器里处理失败了(几何计算组件出错退出)。清洗引擎已重启, 其他页可以照常处理; " +
  "这一页建议改用本地工作台。";

/* 把 Python 侧的异常整理成一句给人看的话 */
function describe(err) {
  const text = String((err && err.message) || err);
  const m = text.match(/(?:BadRequest|NotFound): (.+)\s*$/m);
  if (m) return m[1];
  const lines = text.trim().split("\n");
  return lines[lines.length - 1];
}

function readFiles(dir, names) {
  const files = {};
  const transfer = [];
  for (const name of names) {
    if (!name) continue;
    const bytes = py.FS.readFile(`${dir}/${name}`);
    files[name] = bytes.buffer;
    transfer.push(bytes.buffer);
  }
  return { files, transfer };
}

self.onmessage = async (e) => {
  const { id, action } = e.data;
  try {
    await ensureReady(id);
    if (needRestore && lastUpload && action !== "upload") {
      post(id, "status", { text: "正在把图纸重新装入引擎…" });
      py.FS.writeFile("/tmp/upload.pdf", lastUpload.bytes);
      py.globals.get("dc_upload")(lastUpload.name);
    }
    needRestore = false;
    if (action === "boot") {
      post(id, "done", {});
    } else if (action === "upload") {
      post(id, "status", { text: `正在分析「${e.data.name}」…` });
      lastUpload = { name: e.data.name, bytes: new Uint8Array(e.data.data) };
      py.FS.writeFile("/tmp/upload.pdf", lastUpload.bytes);
      const meta = JSON.parse(py.globals.get("dc_upload")(e.data.name));
      const { files, transfer } = readFiles(
        `/data/uploads/${meta.file_id}/thumbs`, meta.pages.map((p) => p.thumb));
      self.postMessage({ id, type: "done", meta, files }, transfer);
    } else if (action === "clean") {
      post(id, "status", { text: "清洗中…" });
      const report = JSON.parse(py.globals.get("dc_clean")(JSON.stringify(e.data.payload)));
      const out = report.outputs;
      const names = [out.pdf, out.zip, ...out.dxf_files, ...(out.dwg_files || []),
                     ...out.previews, ...(out.overlays || [])];
      const { files, transfer } = readFiles(`/data/jobs/${report.job_id}`, names);
      self.postMessage({ id, type: "done", report, files }, transfer);
    } else {
      throw new Error("未知操作: " + action);
    }
  } catch (err) {
    if (isFatal(err)) {
      ready = null;
      py = null;
      needRestore = true;
      post(id, "error", { message: FATAL_NOTE });
    } else {
      post(id, "error", { message: describe(err) });
    }
  }
};
