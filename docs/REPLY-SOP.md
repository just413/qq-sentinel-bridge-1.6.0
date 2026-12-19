# 推荐回复流程：两次工具调用（SOP）

被哨兵唤醒后，Agent 按下面的固定流程回复 QQ，把工具往返从 4~5 次压到 **1~2 次**。

## 1. 判断要不要看图

唤醒提示词里已经带了最新气泡的 OCR 文字（OCR 优先）：

- **OCR 清晰够用** → 直接处理，**不调用任何读图工具**；
- OCR 乱码 / 缺关键信息 / 需要确认发送者或语气 → 调用一次 `read_image` 看提示里的截图路径。

## 2. 一条 `cua_run_code` 完成「点输入框 → 粘贴 → 回车」

不要把「截图、点击、粘贴、回车、再截图确认」拆成多次调用。整段放进**一个** `cua_run_code`：

```js
const qa = await cua.getApp("C:\\Program Files\\Tencent\\QQNT\\QQ.exe");
const wl = await qa.getWindows();
const wq = await qa.getWindow(wl[0].windowId);
const msg = "<要发到 QQ 的完整文字，不加「自动回复」前缀>";
const sleep = ms => new Promise(r => setTimeout(r, ms));
await wq.getScreenshot();                       // 观察，用于相对坐标
let clicked = false, pasted = false, sent = false;
for (let i = 0; i < 10 && !clicked; i++) { try { await wq.click([297, 867], { relative: true }); clicked = true; } catch (e) { await sleep(4000); } }
await sleep(500);
for (let i = 0; i < 10 && !pasted; i++) { try { await wq.paste(msg); pasted = true; } catch (e) { await sleep(4000); } }
await sleep(600);
if (pasted) for (let i = 0; i < 10 && !sent; i++) { try { await wq.pressKey("Enter"); sent = true; } catch (e) { await sleep(4000); } }
inspect("clicked=" + clicked + " pasted=" + pasted + " sent=" + sent);
```

- **不做截图回执**：回车成功后不再截图确认（用户要求，省 token）。
- 遇到 `USER_ACTIVE`（电脑前有人正在操作）会自动等 4 秒重试。
- `sent=false` 时不要盲目重发；说明没发出去，留待下一轮排查。
- 相对坐标 `[297, 867]` 是 1680×1003 预览下 QQ 输入框位置；QQ 布局变了需要微调。

## 3. Agent 自己的最终回复

在 DSH 窗口里的最终回复只需一两句（如「已回 QQ」）；**QQ 里的回复要完整清楚**，不重复贴两遍长文。

## 约定

- 只有以当前唤醒词开头（见唤醒提示；曾经是 `sys`，后来是自定义中文词）的手机来信才当作指令；否则只记录、不回复。
- 自己发到 QQ 的右侧气泡即使含唤醒词也不会唤醒（哨兵已过滤）。
- 敏感操作（删文件、给别人发消息、付款）先向用户确认。
- 回复 QQ 不加「自动回复」前缀。
