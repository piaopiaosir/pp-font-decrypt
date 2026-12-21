# font-decrypt

雨课堂 + 学习通 **字体混淆解密库**。单文件、零依赖、全内嵌，供油猴脚本通过 `@require` 引用。v1.2.0 起自带**剪贴板解密**：复制页面文字不再得到乱码。

解密全程在浏览器里完成，**不依赖任何后端服务**。

## 用法

推荐用 `@resource` 引入（脚本管理器在安装/更新时下载并缓存，离线可用；拉失败时 `GM_getResourceText` 返回空串，能明确判断）：

```js
// ==UserScript==
// @resource     fontDecryptLib  https://cdn.jsdmirror.com/gh/piaopiaosir/pp-font-decrypt@v1.2.1/font-decrypt.js
// @grant        GM_getResourceText
// ==/UserScript==

(() => {
  const code = GM_getResourceText("fontDecryptLib");
  if (!code) {
    console.warn("[字体解密] 资源缺失，题目可能是乱码");
    return;
  }
  (0, eval)(code);
})();
```

也可以用 `@require`（脚本管理器会在脚本前自动执行，但它拉失败时**没有任何信号**，`window.FontDecrypt` 会一直是 `undefined`，务必自己检测）：

```js
// @require      https://cdn.jsdmirror.com/gh/piaopiaosir/pp-font-decrypt@v1.2.1/font-decrypt.js
```

引入后全局可用 `window.FontDecrypt`：

```js
const FD = window.FontDecrypt;
if (!FD) {
  // 库没加载成功，跳过解密，别让主流程挂掉
}
```

### 学习通（同步）

```js
// 判断当前页面有没有加密文字
if (FD.cxDetect(document)) {
  // 直接解密整个文档（会修改传入的 DOM）
  FD.cxDecode(document);
}
```

### 雨课堂（异步预热 + 同步查表）

```js
// 进到题目页时预热一次（下载字体 → 建表）
await FD.yktPrepare(document);

// 之后同步解密
```

### 不动原 DOM 的用法（推荐）

把题目发给服务端前，克隆一份在克隆体上解密，原页面一个字节都不碰：

```js
const plain = FD.cloneDecrypted(questionElement, 'ykt'); // 或 'cx'
const html = plain.outerHTML;
```

### 剪贴板解密（v1.2.0 起自动接管）

库加载后会自动接管当前文档及**所有同源 iframe**（含后加载/被替换的）的 `copy` 事件：把选区文本解一遍再写回剪贴板，页面本身一个字节都不改。

- 学习通：没解过密的页面会现场建表，用户先复制也能拿到明文；
- 雨课堂：字体表就绪时按表解码（`FD.yktPrepare()` 之后效果最好）；
- 只处理普通文本选区，输入框 / 文本域 / `contenteditable` 一律跳过；
- 同一页面重复加载库是幂等的（每文档只挂一个监听）。

需要关闭自动接管（比如自己要做剪贴板逻辑）：

```js
window.__PP_FONT_DECRYPT_NO_CLIPBOARD__ = true; // 必须在库加载前设置
```

手动安装 / 手动解码：

```js
FD.installClipboard(document);            // 幂等，递归同源 iframe
const plain = FD.decodeText(cipherText, document);
```

## API

| 方法 | 说明 |
|---|---|
| `FD.cxDetect(doc)` | 文档里有没有 `.font-cxsecret` |
| `FD.cxDecode(doc)` | 同步解密整个文档（**会改 DOM**）；v1.0.3 起返回 `{ ok, mapped, total, leftover, reason }`，v1.1.0 起额外返回 `{ textNodes, attrs }`（实际改动的文本节点数 / 属性数） |
| `FD.cxStats(doc)` | 学习通：最近一次解密的诊断（失败原因 `no-style` / `no-base64` / `font-parse` / `glyph-error` / `table-miss`、命中数、字体字节数） |
| `FD.yktDetect(doc)` | 文档里有没有 `.xuetangx-com-encrypted-font` |
| `FD.yktPrepare(doc)` | 异步预热雨课堂字体表，返回 `Promise<boolean>` |
| `FD.yktMap()` | 拿当前已就绪的映射表，未就绪返回 `null` |
| `FD.yktStats()` | 诊断：`{exact, geom, fail, total}` |
| `FD.cloneDecrypted(el, platform)` | 克隆并解密，返回克隆体；失败时返回未解密的克隆体 |
| `FD.decodeText(text, doc)` | v1.2.0：解码一段文本（学习通 + 雨课堂），解不了时原样返回 |
| `FD.installClipboard(doc)` | v1.2.0：给文档及同源 iframe 子树挂 `copy` 解密（幂等） |
| `FD.tables` | 两张表的版本标识 |

## 工作原理

两个平台的字体混淆机制相同：**字形没有变，只是 cmap 被打乱**。所以只要能算出「这个字形长什么样」的指纹，就能反查它是哪个字。

| | 学习通 | 雨课堂 |
|---|---|---|
| 加密节点 | `.font-cxsecret` | `.xuetangx-com-encrypted-font` |
| 字体来源 | `<style>` 内 base64 内嵌 TTF | `@font-face` 远程 `.ttf` |
| 字形指纹 | `md5(Typr.glyphToPath)` 取后 8 位 | `FNV-1a(glyf 原始点坐标)` 取 8 位 |
| 查表方式 | 单级精确匹配 | **两级**：精确坐标 → 几何兜底 |
| 表规模 | 20906 条 | 20975 条 + 881 条兜底 |

## v1.2.1 变更

- 按文档选择字体，避免多个框架之间串用字体映射。
- 复制时保留编辑器中的选区，文档已失效时保留原文。
- 同一字体的并发加载可共享请求，单次等待超时不影响其他调用。

## v1.2.0 变更（剪贴板解密）

- 页面文字被混淆字体覆盖时，选中复制得到的是密文码点。v1.2.0 在 `copy` 事件里解码选区并写回剪贴板，页面 DOM 不动；
- 自动递归安装到**同源 iframe 并用 1.5s 周期重扫**：学习通作业/测验都在 iframe 里，且 iframe 是后加载、内容会被整页替换的，只在顶层装一次永远装不到深层的 `frame_content`；
- 新增 `FD.decodeText()` / `FD.installClipboard()`，宿主可手动接管；
- 库加载即自动接管，可用 `window.__PP_FONT_DECRYPT_NO_CLIPBOARD__ = true` 关闭。

## v1.1.0 变更（学习通解密方式）

老版本是「取出 `.font-cxsecret` 的 `innerHTML`，对每个码点 `new RegExp` 做整段字符串替换」。两个硬伤：

1. **会破坏 DOM 结构**：密文汉字若出现在标签名或属性值里，会被一起替换；`<img>`、嵌套 `<span>` 有概率被改坏。
2. **属性里的密文解不掉**：判断题靠 `aria-label="正确选择"` 定位、连线题靠 `data="A"` 定位，这些属性一直是密文，只能靠文本兜底。

v1.1.0 改为：

- `TreeWalker` 遍历子树，只改文本节点的 `nodeValue`，结构一个字节都不动；
- 单独遍历属性值，跳过 `class / id / style / src / srcset / href / action` 这些结构性属性；
- 建表时的码点收集也把属性值算进去（否则属性里的密文根本不在表里）；
- charCode 表转 `Map` 只做一次，去掉逐码点编译正则的开销；
- `cloneDecrypted(el, 'cx')` 现在会保留标签结构（老版本用 `textContent` 赋值，会把 `<img>` 一起丢掉）。

## 体积

单个文件约 **667 KB**（gzip 后约 **330 KB**）。表数据占绝大部分，属于一次性加载，油猴会永久缓存。

## 已知限制

- 雨课堂的表是**静态表**。如果官方更换了混淆字体（字形轮廓变化），表会失效，需要用新字体重新生成。运行时可调用 `FD.yktStats()` 观察 `fail` 占比，一旦明显升高就说明字体换版本了。
- 学习通的表同样是静态表（20906 条，与 `ttf/2.0/table.json` 逐条一致）。字形变了会表现为 `cxStats().reason === "table-miss"`，以前是静默失败。
- v1.0.3 起 `findCipherStyle()` 会兜底「`.font-cxsecret` 规则和 `@font-face` 被拆到两个 `<style>`」的页面结构；base64 的单/双/无引号都能取。
- 雨课堂精确表 20975 条而非 20976：原表中「墫 / 壿」两个极生僻字的 32 位 FNV 指纹碰撞，合并成了 1 条。影响可忽略；要消除需改用 64 位哈希并重新生成整张表。
- 只处理 BMP 范围内的常用汉字，扩展区生僻字不覆盖。

## License

MIT，见 [LICENSE](LICENSE)。
