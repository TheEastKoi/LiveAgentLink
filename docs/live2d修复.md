一句话：**不是模型的问题，是渲染器默认走的“经典 clipping”路径根本没有把遮罩画进遮罩缓冲**。修法是把渲染器实例切到高精度遮罩——一行开关，我改在自己工程的 `app.js` 里，没碰库。

```
<html style="margin:0;padding:0;">
<title>Live2D 遮罩失效根因与修复路径</title>
<div style="width:100%;box-sizing:border-box;font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;color:#111827;background:#fff;padding:2px 0 0;">
  <div style="display:flex;flex-wrap:wrap;align-items:baseline;gap:10px;margin:0 0 10px;">
    <div style="font-size:17px;font-weight:700;">同一个 drawDrawable，两条路径</div>
    <div style="font-size:13px;color:#6b7280;">源码：cubismrenderer_webgl.js:709–757 · 开关来源：cubismrenderer.js:76</div>
  </div>

  <svg viewBox="0 0 1180 400" width="100%" style="display:block;" xmlns="[http://www.w3.org/2000/svg](http://www.w3.org/2000/svg)">
    <!-- 入口节点 -->
    <rect x="300" y="6" width="580" height="78" rx="10" fill="#1f2937"/>
    <text x="590" y="34" text-anchor="middle" fill="#ffffff" font-size="15" font-weight="700" font-family="Consolas,monospace">if (clipContext != null && isUsingHighPrecisionMask())</text>
    <text x="590" y="56" text-anchor="middle" fill="#d1d5db" font-size="13">clear 缓冲 + 逐 mask mesh 绘制 + endDraw，整段都在这个 if 里</text>
    <text x="590" y="74" text-anchor="middle" fill="#9ca3af" font-size="12">模型未开 blend 模式 → 该开关默认 false</text>

    <!-- 分叉箭头 -->
    <path d="M420 84 C360 100 320 106 300 120" stroke="#f59e0b" stroke-width="2" fill="none"/>
    <polygon points="300,120 308,111 310,121" fill="#f59e0b"/>
    <text x="316" y="108" fill="#b45309" font-size="13" font-weight="700">false</text>

    <path d="M760 84 C820 100 862 106 884 120" stroke="#059669" stroke-width="2" fill="none"/>
    <polygon points="884,120 874,121 876,111" fill="#059669"/>
    <text x="812" y="108" fill="#047857" font-size="13" font-weight="700">true（强制开启）</text>

    <!-- 左：默认路径 -->
    <rect x="18" y="124" width="566" height="266" rx="12" fill="#fffbeb" stroke="#fbbf24" stroke-width="1.5"/>
    <rect x="18" y="124" width="566" height="34" rx="12" fill="#f59e0b" opacity="0.16"/>
    <text x="40" y="147" fill="#b45309" font-size="14" font-weight="700">默认：经典路径（跳过大括号内全部代码）</text>
    <text x="40" y="186" fill="#3f3f46" font-size="14">① 遮罩缓冲从未被 clear 成 1.0，也从未画过任何 mask mesh</text>
    <text x="40" y="214" fill="#3f3f46" font-size="14">② 缓冲纹理保持初始 0，而 shader 语义里 0 ＝“可绘制”</text>
    <text x="40" y="242" fill="#3f3f46" font-size="14">③ 结果等价于“全图都不裁剪”，遮罩形同虚设</text>
    <text x="40" y="286" fill="#b45309" font-size="14" font-weight="700">外露物：口腔褐色块 / 额头白矩形 / 胸口衣料缺口</text>
    <text x="40" y="312" fill="#6b7280" font-size="13">探针实测：hq=false，181 个 drawable 带遮罩且 _isUsing 全为真</text>
    <text x="40" y="336" fill="#6b7280" font-size="13">—— 遮罩“建好了”，但一次都没被画进缓冲</text>

    <!-- 右：修复路径 -->
    <rect x="596" y="124" width="566" height="266" rx="12" fill="#ecfdf5" stroke="#34d399" stroke-width="1.5"/>
    <rect x="596" y="124" width="566" height="34" rx="12" fill="#10b981" opacity="0.16"/>
    <text x="618" y="147" fill="#047857" font-size="14" font-weight="700">修复：useHighPrecisionMask(true)</text>
    <text x="618" y="186" fill="#3f3f46" font-size="14">① viewport 切到 256×256，clearColor(1,1,1,1) 清空缓冲</text>
    <text x="618" y="214" fill="#3f3f46" font-size="14">② 按 _clippingIdList 逐个把遮罩部件画进 mask 纹理</text>
    <text x="618" y="242" fill="#3f3f46" font-size="14">③ endDraw 后该部件带 mask 采样绘制，超出部分被裁掉</text>
    <text x="618" y="286" fill="#047857" font-size="14" font-weight="700">结果：五官恢复原画，三处瑕疵同时消失（图 01 / 02）</text>
    <text x="618" y="312" fill="#6b7280" font-size="13">代价：每个遮罩部件多一次 FBO 绘制，draw call 上升</text>
    <text x="618" y="336" fill="#6b7280" font-size="13">可 ?hq=0 一键退回旧路径做 A/B 对比</text>
  </svg>

  <div style="margin:10px 0 0;font-size:13px;color:#6b7280;">shader 语义：mask 纹理 1 ＝ 裁掉，0 ＝ 保留；缓冲没被清成 1，就等于全部保留。</div>
</div>
</html>
```

**怎么找到的（排除法，7 步）**

1. 换库自带 `Hiyori.zip` 渲染 → 干净 → 排除渲染管线本身
2. `--use-angle=d3d11` vs `swiftshader` 出图逐像素一致 → 排除显卡/驱动
3. 探针核对 `textureIndices` 全在 0–4，5 张贴图 → 排除贴图串页
4. 读 `drawDrawable` 源码，看到第 718 行的 `if (clipContext != null && this.isUsingHighPrecisionMask())` —— 遮罩绘制整段被包在里面；而 `cubismrenderer.js:76` 只在 `isBlendModeEnabled()` 时才置 true
5. 运行时探针 `window.__clipInfo()`：`hq:false`、`bufferSize:256`、`ctxListLen:715`、`nonNull:181`、`isUsing:181` —— 遮罩上下文全建好了，只是从不被绘制
6. **反证**：`?hidemasked=1` 隐藏所有带遮罩的可见单元 → 褐色大嘴、额头白块、袖口阴影**同时**消失 → 元凶锁定
7. **正证**：`?hq=1` 强制开启 → 全部恢复正常

顺带说下为什么不能“把遮罩部件直接剔除”：试过 `skipmask=1`，画面直接崩（背面长发露出、四肢错位）——因为大量部件**既当遮罩又是前景**，只能让遮罩生效，不能删。

**落地的代码**（`viewer/src/app.js:193`，`model.load()` 之后）：

```
await model.load(MODEL_URL);
if (typeof model.getRenderer === "function") {
  const r = model.getRenderer();
  if (r && typeof r.useHighPrecisionMask === "function") {
    r.useHighPrecisionMask(q.get("hq") !== "0");   // 默认 true；?hq=0 退回旧路径对比
  }
}
```

写在 `app.js` 而不是改库，是为了 `npm i` 升级/重装不冲突，同时留 `?hq=0` 做前后对比图。唯一真正的代价是高精度遮罩会给每个带遮罩的部件多一次 256×256 FBO 绘制，桌面端无感，将来若上移动端或低端机、掉帧明显，可以只在“脸特写/截图”场景开、常态关。
