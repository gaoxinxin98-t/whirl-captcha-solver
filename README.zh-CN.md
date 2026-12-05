# whirl-captcha-solver

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.10%2B-blue.svg)](https://www.python.org/)
[![Node](https://img.shields.io/badge/Node-18%2B-green.svg)](https://nodejs.org/)

[English](README.md)

**在真实浏览器里解字节跳动 verifyCenter「whirl」双图旋转拼图验证码**：拦截挑战原图 →
用接缝圆环扫描估算旋转角 → 校准内外圈反向旋转速率 → 用步进拖动完成验证。
另含滑块拼图缺口求解器，以及一个完整的、纯环境变量驱动的短信登录参考流程。

适用场景：登录**你自己的账号**、做**已获授权的测试**时被这类验证码拦住（参考场景是
飞书招聘系站点的短信登录）。请先读[免责声明](#免责声明)。

## 特性

- **接缝圆环估角**：旋转拼图的错位只在两圆接缝处可观测，估角器只采样接缝内外侧的
  圆环信号——弱纹理照片（特征点法 ORB/SIFT 基本找不到匹配）也能解。
- **三法互校验**：边界连续性扫描 B(φ)（主力）、圆环展开一维 NCC、tenon（可选）。
  三者互差 ≤ ~4° 才允许拖动。
- **拦截原图估角**：永远用网络拦截拿到的原始图片字节估角，不用页面截图
  （截图是双圆合成图，会匹配到自己）。
- **自校准速率**：用一次探针拖动实测双圆的 CSS 旋转角并拟合速率，不迷信常数。
  （verifyCenter whirl 实测：内外圈以 ±0.662°/px **反向旋转**，相对速率
  1.324°/px——在 4 个生产站点测得完全一致。）
- **步进拖动**：12px 一步带停顿、无过冲回拉、松手前读一次实时角度校验。
  快速 ease 拖动 + 过冲回拉即使角度全对也会被判失败——**拖法本身是解法的一部分**。
- **挑战图健康检查 + 止损**：坏图（`[5201]` 类报错）、空白/加载中图（std ≈ 0）
  只刷新不拖；硬性预算：每图 ≤ 3 拖、每会话 ≤ 3 图。
- **滑块拼图求解**：alpha 掩膜模板匹配 + Canny 边缘匹配双法找缺口。
- **Agent 友好**：附 [`SKILL.md`](SKILL.md) 操作手册，AI agent 可直接照做，
  含全部踩坑清单。

## 原理

```mermaid
flowchart TD
    A[真实浏览器里点「获取验证码」] --> B{弹出验证?}
    B -->|旋转拼图| C[拦截内/外圈原图]
    C --> D{挑战图健康?<br/>std ≥ 4、无加载报错}
    D -->|否| E[刷新 / 等待新图]
    E --> C
    D -->|是| F[三法估角: B扫描 + NCC + tenon]
    F --> G{互差 ≤ ~4°?}
    G -->|否| E
    G -->|是| H{速率已校准?}
    H -->|否| I[本题做校准拖动<br/>拟合反向旋转速率]
    I --> C
    H -->|是| J[步进拖动到目标位<br/>校验实时角度、至多微调一次]
    J --> K{通过?}
    K -->|是| L[短信已发 → 同会话内取码提交]
    K -->|否, 预算未尽| C
    K -->|预算耗尽| M[停手并汇报]
```

完整方法论、实测数据与失败分析见 [docs/METHOD.md](docs/METHOD.md)。

## 实测结果

真实端到端运行（短信登录流程，2026 年 12 月）。"求解拖动"指速率已校准、
估角已互校验后的第一次拖动：

| 目标（均为 verifyCenter whirl，aid=2039） | 估角互差 | 求解拖动 | 端到端角度误差 | 结果 |
|---|---|---|---|---|
| 飞书招聘租户 A（投递页） | ≤ 3.75° | 第 1 次 | 0.15° | 登录成功 |
| 飞书招聘租户 B（岗位页） | ≤ 0.5° | 第 1 次 | 0.32° | 登录成功 |
| 飞书 ATSX 白标站（自有域名） | ≤ 2.5° | 第 1 次 | ~0.4° | 登录成功 |
| 飞书招聘租户 C（登录页） | ≤ 4.25° | 第 1 次 | ≤ 0.5° | 登录成功 |

离线合成自测（CI 中运行）：

| 求解器 | 测试 | 误差 |
|---|---|---|
| `whirl_angle.py` | 内圈烘焙 +137°，求恢复角 φ=223° | 0.0°（B 扫描），NCC 互差 0.5° |
| `slide_gap.py` | 已知位置的合成缺口 | 0–2 px |

同一套拟人拖动纪律也用于普通轨道滑块（如闲鱼登录），单次验证约 3.5 秒。

## 快速开始

```bash
git clone https://github.com/gaoxinxin98-t/whirl-captcha-solver.git
cd whirl-captcha-solver

# Python 估角器
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt

# 离线自测（不联网、不开浏览器）
python tests/test_whirl_angle.py
python tests/test_slide_gap.py

# 手工估一张挑战图
python src/whirl_angle.py inner.png outer.png 211 347 0 0
```

跑完整参考登录流程（Node + patchright 驱动的 Chromium）：

```bash
npm install
npx patchright install chromium

TARGET_URL='https://<租户>.jobs.example.com/login' \
PHONE='<你的手机号>' \
CODE_API_URL='https://<你的取码接口>/api/latest' \
CODE_API_TOKEN='<令牌>' \
PYTHON_BIN=.venv/bin/python \
node examples/feishu_sms_login.mjs
```

## 作为 Python 库使用

```python
import sys
sys.path.insert(0, "src")
from whirl_angle import estimate

est = estimate("inner.png", "outer.png",
               inner_disp_w=211, outer_disp_w=347,
               off_x=0, off_y=0, rate=1.324)   # 速率请先校准！
print(est["chosen"])        # {'phi_cv2': ..., 'css_deg': ..., 'drag_px': ...}
print(est["agreement"])     # 三法互差（度）

from slide_gap import find_gap
res = find_gap("piece.png", "bg.png")
print(res["chosen"])        # {'x': ..., 'via': 'mask+edge-agree'}
```

## 作为 AI Agent Skill 使用

把本仓库（或只取 `SKILL.md` + `src/`）放进你的 agent 技能目录即可。
`SKILL.md` 是完整操作手册：分步流程、关键参数、硬性止损线，以及踩坑清单
（iframe 坐标偏移、会话绑定、国家码被重置、`time` 与 `ts` 字段坑等），
agent 可直接照做。

## 配置说明

参考流程全部走环境变量：

| 变量 | 必填 | 说明 |
|---|---|---|
| `TARGET_URL` | 是 | 要打开的登录页 URL |
| `PHONE` | 是 | 登录用的手机号（你自己的） |
| `CODE_API_URL` | 是 | 返回最新短信 JSON 的 GET 接口（需含验证码与精确的 `ts` 时间戳字段） |
| `CODE_API_TOKEN` | 否 | 以 `?token=…` 形式拼到 `CODE_API_URL` |
| `PROFILE_DIR` | 否 | 浏览器持久化 profile 目录（默认 `./profile`）；登录态按站点隔离，建议每租户一个 |
| `PROXY_SERVER` | 否 | 浏览器代理，如 `http://127.0.0.1:8080`（你的网络需要代理时才用） |
| `PYTHON_BIN` | 否 | 带 numpy/opencv 的 Python（默认 `python3`） |
| `WHIRL_RATE` | 否 | 跳过校准、直接用该相对速率（°/px）；verifyCenter 默认 1.324，但新目标请先校准 |

## FAQ

**角度估得准，拖动还是失败？**
先换拖法，别怀疑估角：用步进拖动（12px 步进、带停顿、无过冲回拉、松手前校验
一次）。另外确认速率是在 `<img>` 双圆元素上校准的——读到中间层包装元素会得到
错误速率（曾这样测出 2.29°/px；双圆相对速率是 1.324°/px）。

**三法互差很大 / 分数曲线全平？**
弱纹理挑战图。别拖，刷新换图——这是设计内结果，不是 bug。

**弹窗显示图片加载失败（如 `[5201]`）或圆盘是空白的？**
挑战图不可用。估角器会报 `img_std`；流程会等待或刷新，而不是在坏图上浪费拖动。

**能不能重放验证码的接口直接提交结果？**
不能——挑战数据是加密的且与浏览器会话/设备绑定，角度正确也会被拒。
必须在真实浏览器会话里解。

**不同公司的招聘站之间登录态通用吗？**
不通用，这类 ATS 的登录态按租户子域隔离，每个租户用独立的浏览器 profile。

## 免责声明

本项目仅用于操作**你自己的账号**，以及对你有权访问的系统做**已获授权**的
测试与研究。验证码系统本就是为了拦截自动化；将本代码用于未授权访问他人
账号或服务、或违反目标站点条款的行为，在你的司法辖区可能违法，后果自负。
本项目按"现状"提供，不作任何担保。

## Roadmap

- [ ] 滑块拼图求解器的真实站点验证（目前仅合成自测）
- [ ] 按验证码家族可插拔的拖动轨迹配置
- [ ] 引入模型估角（如 AntiCAP 风格）作为第四路校验
- [ ] 抓图回放基准：用已捕获的挑战图离线评测估角器

## 参与贡献

欢迎 issue 和 PR，尤其是：估角精度改进、其他验证码家族的校准数据、新的
完整示例。反馈估角问题时请附合成图或已脱敏的挑战图，并先跑离线自测：

```bash
python tests/test_whirl_angle.py && python tests/test_slide_gap.py
```

## 许可证

[MIT](LICENSE)
