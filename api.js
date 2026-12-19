/* 工作台与清洗引擎之间的接口。界面(app.js)只调用这里的四个方法, 不关心引擎在哪里运行:
 *   upload(file, onStatus)  -> 上传分析结果(meta)
 *   clean(payload, onStatus) -> 清洗报告(report)
 *   thumbUrl(fileId, name)   -> 缩略图地址
 *   downloadUrl(jobId, name) -> 结果文件地址
 */
"use strict";

(function () {
  /* ---------------- 引擎在本机 Python 服务里 ---------------- */
  const serverApi = {
    mode: "server",
    async upload(file) {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      if (!res.ok) throw new Error((await res.json()).detail || res.statusText);
      return res.json();
    },
    async clean(payload) {
      const res = await fetch("/api/clean", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error((await res.json()).detail || res.statusText);
      return res.json();
    },
    thumbUrl: (fileId, name) => `/api/thumb/${fileId}/${name}`,
    downloadUrl: (jobId, name) => `/api/download/${jobId}/${name}`,
  };

  /* ---------------- 引擎在浏览器里(Pyodide, 跑在 Web Worker 中) ---------------- */
  function makeWasmApi() {
    let worker = null;
    let seq = 0;
    const pending = new Map();   // 请求号 -> {resolve, reject, onStatus}
    const blobs = new Map();     // "fileId/name" 或 "jobId/name" -> blob 地址
    const MIME = { png: "image/png", pdf: "application/pdf", zip: "application/zip", dxf: "application/dxf" };

    function keep(scope, files) {
      for (const [name, buf] of Object.entries(files)) {
        const ext = name.split(".").pop().toLowerCase();
        const old = blobs.get(`${scope}/${name}`);
        if (old) URL.revokeObjectURL(old);
        blobs.set(`${scope}/${name}`,
          URL.createObjectURL(new Blob([buf], { type: MIME[ext] || "application/octet-stream" })));
      }
    }

    function start() {
      if (worker) return;
      worker = new Worker("engine-worker.js?v=" + (window.DC_BUILD || ""));
      worker.onmessage = (e) => {
        const msg = e.data;
        const job = pending.get(msg.id);
        if (!job) return;
        if (msg.type === "status") {
          if (job.onStatus) job.onStatus(msg.text);
        } else if (msg.type === "done") {
          pending.delete(msg.id);
          job.resolve(msg);
        } else if (msg.type === "error") {
          pending.delete(msg.id);
          job.reject(new Error(msg.message));
        }
      };
      worker.onerror = (e) => {
        for (const job of pending.values()) job.reject(new Error(e.message || "清洗引擎加载失败"));
        pending.clear();
        worker = null;
      };
    }

    function call(action, payload, transfer, onStatus) {
      start();
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject, onStatus });
        worker.postMessage({ id, action, ...payload }, transfer || []);
      });
    }

    return {
      mode: "wasm",
      /* 提前把引擎装起来(页面一打开就开始, 用户选文件时多半已经装好) */
      warmUp(onStatus) { return call("boot", {}, [], onStatus).catch(() => {}); },
      async upload(file, onStatus) {
        const buf = await file.arrayBuffer();
        const msg = await call("upload", { name: file.name, data: buf }, [buf], onStatus);
        keep(msg.meta.file_id, msg.files);
        return msg.meta;
      },
      async clean(payload, onStatus) {
        const msg = await call("clean", { payload }, [], onStatus);
        keep(msg.report.job_id, msg.files);
        return msg.report;
      },
      thumbUrl: (fileId, name) => blobs.get(`${fileId}/${name}`) || "",
      downloadUrl: (jobId, name) => blobs.get(`${jobId}/${name}`) || "",
    };
  }

  window.DC_API = window.DC_MODE === "wasm" ? makeWasmApi() : serverApi;
})();
