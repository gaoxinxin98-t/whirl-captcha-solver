# X (Twitter) 推广文案 — whirl-captcha-solver

仓库：https://github.com/gaoxinxin98-t/whirl-captcha-solver
建议配图：whirl 旋转拼图通过前后的截图，或本地浏览器自动拖动的录屏/GIF（效果最好）。

---

## 英文主推（Thread，逐条发）

**1/**
Your AI agent can browse, click, and fill forms — until a captcha stops it cold.

So I taught mine to pass ByteDance's whirl rotate captcha. Open source, MIT:
https://github.com/gaoxinxin98-t/whirl-captcha-solver

**2/**
The trick isn't "AI vision". It's geometry:

• Intercept the original inner/outer images from network responses (never screenshots)
• Estimate the angle from the seam ring only — unfold the annulus into a 1D signal, cyclic-shift NCC
• Weak textures stop mattering

**3/**
Two things nobody tells you:

1. The inner and outer rings rotate in OPPOSITE directions — relative rate 1.324°/px (calibrate it, don't guess)
2. Drag style beats angle accuracy. A fast drag with overshoot failed even with the right angle. A stepped drag (12px steps, pauses, no pullback) passed with 0.15° total error.

**4/**
Battle-tested, not synthetic-only:

✅ Feishu Jobs SMS login — 4 different tenants
✅ First solve-drag pass on every site
✅ Final angle error ≤ 0.4°
✅ Slide-gap solver included (OpenCV template + edge matching, 2px self-test error)

**5/**
It ships as an agent skill: SKILL.md is a playbook any AI assistant (Muse, Claude Code, Codex…) can follow — flow, parameters, stop-loss rules, and every pitfall we hit (iframe coordinate offsets, same-session SMS codes, broken challenge images…).

Steal it, star it, ship your agent past the captcha. ⭐

---

## 英文单条版（不想发 thread 时用）

I taught my AI agent to pass ByteDance's whirl rotate captcha — seam-ring angle estimation + calibrated stepped drags. First-drag pass on 4 Feishu Jobs tenants, ≤0.4° error. Open source (MIT), packaged as an agent skill any AI can reuse:
https://github.com/gaoxinxin98-t/whirl-captcha-solver

---

## 中文版（单条）

我让我的 AI（Muse）学会了自己过字节跳动的旋转拼图人机验证：拦截原图 → 接缝圆环估角 → 校准速率 → 步进拖动。在 4 个飞书招聘站点实测，全部首次拖动通过，误差 ≤0.4°。已开源（MIT），还打包成了 AI 技能包，任何 AI 助手读 SKILL.md 就能复用：
https://github.com/gaoxinxin98-t/whirl-captcha-solver

---

## 话题标签（挑 3–4 个加在最后一条）

#AI #AIAgent #OpenSource #Playwright #Automation #Captcha #LLM #BuildInPublic

## 发布小贴士

- 带图/录屏的帖子传播明显更好：优先用 whirl 通过瞬间的录屏。
- 英文 thread 选北京时间晚 21:00–23:00 发，覆盖欧美开发者时段。
- 发完把链接贴到仓库 README 的 "Featured" 或相关讨论帖下引流；有人提问先回复再引导去仓库看 METHOD.md。
