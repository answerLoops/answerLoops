<p align="center">
  <a href="https://answerloops.com?utm_source=github&amp;utm_medium=readme&amp;utm_campaign=repo&amp;utm_content=hero">
    <img src="./.github/readme/logo.svg" alt="answerLoops logo" width="120" height="120" />
  </a>
</p>

<h1 align="center">answerLoops</h1>

<h2 align="center">Give your community the answers they need.<br />Get your time back.</h2>

<p align="center">answerLoops drafts replies from your guides, FAQs, and documentation. A second AI agent checks the answers, and your team stays in control of what gets posted.</p>

<p align="center"><sub>Works with Discord · Slack · GitHub · Discourse · Circle · Telegram · Email · Google Chat · your website</sub></p>

<p align="center">
  <a href="https://answerloops.com/login?plan=standard&amp;interval=monthly&amp;utm_source=github&amp;utm_medium=readme&amp;utm_campaign=repo&amp;utm_content=hero&amp;ref=readme"><strong>Start free trial →</strong></a> ·
  <a href="https://answerloops.com/?utm_source=github&amp;utm_medium=readme&amp;utm_campaign=repo&amp;utm_content=hero#time-savings">Calculate your time savings</a> ·
  <a href="https://answerloops.com/docs/quickstart-cloud?utm_source=github&amp;utm_medium=readme&amp;utm_campaign=repo&amp;utm_content=hero">Watch the 45-second setup</a> ·
  <a href="#self-host">Self-host</a> ·
  <a href="https://answerloops.com/docs?utm_source=github&amp;utm_medium=readme&amp;utm_campaign=repo&amp;utm_content=hero">Docs</a>
</p>

<p align="center">Every feature is free for 14 days. Then from $39/mo (billed annually). No card required, no obligation.</p>

<div align="center">

[![GitHub stars](https://img.shields.io/github/stars/answerLoops/answerLoops?style=flat-square&logo=github&label=stars)](https://github.com/answerLoops/answerLoops/stargazers)
[![CI](https://img.shields.io/github/actions/workflow/status/answerLoops/answerLoops/ci.yml?branch=main&label=CI&logo=github&style=flat-square)](https://github.com/answerLoops/answerLoops/actions/workflows/ci.yml)
[![Security](https://img.shields.io/github/actions/workflow/status/answerLoops/answerLoops/security.yml?branch=main&label=security&logo=github&style=flat-square)](https://github.com/answerLoops/answerLoops/actions/workflows/security.yml)
[![License](https://img.shields.io/github/license/answerLoops/answerLoops?style=flat-square&label=license&color=082e50)](./LICENSE)
[![Container downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2FNathanTarbert%2F4bd9b9314ea3e912720fbac75d3a94be%2Fraw%2Fcontainer-pulls.json&style=flat-square)](https://github.com/answerLoops/answerLoops/pkgs/container/answerloops)
[![npm](https://img.shields.io/npm/v/%40answerloops%2Fagent-sdk?style=flat-square&label=agent-sdk&logo=npm)](https://www.npmjs.com/package/@answerloops/agent-sdk)
[![Secured by Cycode](./.github/readme/cycode-badge.svg)](https://cycode.com)
</div>

<a id="why-answerloops"></a>

## Give your team more time for your community

Finding the right guide, checking the details, and writing the same answer in another channel takes time. answerLoops helps your team spend less of it on repeat questions and more on helping members grow, building relationships, creating content, and gathering feedback.

- **Start with a draft, not a blank page.** Put the guides and FAQs you already maintain to work. A separate reviewing agent checks each draft against its sources.
- **Stay in control.** Your team approves, edits, or dismisses drafts before they post by default. Automatic community replies are off by default.
- **Track questions through resolution.** Questions from connected channels become tickets in one inbox, with the original conversation and status together.
- **Make the next question easier to answer.** Reuse useful resolutions as knowledge base articles, and help members find answers on your website from the same guides.

## How a member gets an answer

![A member asks where to watch a workshop replay. answerLoops drafts from the replay guide and checks the answer against it. A qualifying reply can post automatically when enabled. Otherwise the question waits for your team.](./.github/readme/member-answer-workflow.svg)

When your guides cover a question, answerLoops prepares and checks the draft so your team can decide what gets posted. If your guides don't cover it, the ticket stays with your team for follow-up. If you enable automatic replies, only qualifying drafts post automatically.

## How much time could your team get back?

If your team receives 500 questions a month, your guides cover 60%, and preparing an answer takes 8 combined team minutes versus 2 minutes to review a draft, that's an estimated **30 hours a month, or 360 hours a year**.

This is an illustrative estimate, not measured customer results. [Calculate your team's potential time savings](https://answerloops.com/?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=calculator#time-savings) using your own question volume, preparation time, review time, and optional team time value.

## Answer website visitors from the same docs

Help members find answers directly on your website from published guides, without waiting for your team or needing an account. If your guides don’t cover a question, AI Chat can collect an email so your team can follow up. Custom branding is available on Pro and Enterprise.

[Try it on our site](https://answerloops.com?ref=README) · [Add AI Chat to your site](https://answerloops.com/docs/product/ai-chat#set-it-up)

![Animated example: a player opens Lanternfall’s branded chat and asks about playing with friends on another platform. The assistant pauses, explains how to join, and links to the cross-play guide.](./.github/readme/website-chat-widget.svg)

<details>
<summary><strong>See the workspace</strong></summary>

![answerLoops dashboard with the shared support queue and ticket status](./public/docs/shots/dashboard.webp)

![The unified ticket inbox with source channels and ticket status](./public/docs/shots/tickets-list.webp)

![A support ticket with the original question, drafted answer, and AI review](./public/docs/shots/ticket-detail-review.webp)

</details>

## Get started

https://github.com/user-attachments/assets/70cfbdbb-2919-4f66-b96e-8510be58d077

**Start on the hosted app**

[Start a free trial](https://answerloops.com/login?plan=standard&interval=monthly&utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=get-started&ref=readme) and be live in under 10 minutes: connect a community, add your guides, and review your first drafts. Every feature is free for 14 days, then plans start at $39/mo billed annually ($49/mo billed monthly) if you choose to continue. No card required, nothing to install, and AI usage is included up to plan limits so you can start without a provider key. The [Cloud quickstart](https://answerloops.com/docs/quickstart-cloud?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=get-started) walks through each step.

<a id="self-host"></a>

**Self-host with one command**

```bash
npx @answerloops/agent-sdk setup
```

You'll need Node.js 18 or newer, Git, Docker with Compose, Google OAuth credentials, and an AI provider key. The command checks prerequisites, generates your secrets, starts the published image, and verifies `/api/health`. It runs a bundled PostgreSQL database for you, or uses your own if you set `DATABASE_URL`. If something is missing, it tells you what to add to `.env`. Add it and run the command again. See the [self-hosting guide](https://answerloops.com/docs/quickstart-self-host?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=get-started) for each value, or the [Docker guide](https://answerloops.com/docs/self-hosting/docker?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=get-started) if you'd rather run Compose yourself.

**Let your agent set it up**

```bash
npx @answerloops/agent-sdk skills answerloops-setup answerloops-operate
```

This installs two Claude Code skills, one to set up a new instance and one to operate an existing workspace. Other MCP clients can connect through the [MCP guide](https://answerloops.com/docs/integrations/mcp?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=get-started). Everything your agent can do is in the [agent skills guide](https://answerloops.com/docs/integrations/agent-skills?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=get-started).

## Community

- [Ask a question in GitHub Discussions](https://github.com/answerLoops/answerLoops/discussions). Get help setting up answerLoops or share what you’re trying to do.
- [Follow @answerLoops on X](https://x.com/answerLoops). See product updates and what we’re working on.
- [Star the repository](https://github.com/answerLoops/answerLoops). Help other teams find answerLoops.

## How it compares

Compare community support workflows, pricing, connected channels, and how each platform handles answer review. Start with [Pylon](https://answerloops.com/vs/pylon), [Plain](https://answerloops.com/vs/plain), [Zendesk AI](https://answerloops.com/vs/zendesk-ai), [Kapa.ai](https://answerloops.com/vs/kapa-ai), [Bettermode](https://answerloops.com/vs/bettermode), or [Intercom Fin](https://answerloops.com/vs/intercom). [Browse all comparisons](https://answerloops.com/alternatives).

## FAQ

<details>
<summary><strong>What does answerLoops do?</strong></summary>

answerLoops helps teams get time back by turning questions from connected channels into tickets, preparing replies from your guides, and checking drafts with a separate reviewing agent. Your team approves community replies by default. Save useful resolutions so the next question is easier to answer.

</details>

<details>
<summary><strong>Is answerLoops only for developer communities?</strong></summary>

No. It is built for community managers, course and membership teams, creators, customer support teams, DevRel, and open-source maintainers who want to give members answers from the knowledge they already have.

</details>

<details>
<summary><strong>Does answerLoops work with Discord and Slack at the same time?</strong></summary>

Yes. Connected community channels share one knowledge base and one ticket queue, so your team can track questions through resolution without jumping between platforms.

</details>

<details>
<summary><strong>What can I use as a knowledge source?</strong></summary>

Import documentation pages, upload files, or connect a GitHub repository or Notion workspace. You can also save useful ticket resolutions to the knowledge base.

</details>

<details>
<summary><strong>Can I review answers before they are sent?</strong></summary>

Yes, for connected community channels. Automatic replies are off by default, so your team can review drafts first. Questions that need attention stay in your team’s queue.

</details>

<details>
<summary><strong>When does answerLoops reply automatically?</strong></summary>

Automatic replies are off by default on connected support channels. A separate review step checks drafts against their sources. When you enable automatic replies for a channel, drafts can post if they meet its confidence threshold. Other drafts wait for your team.

</details>

<details>
<summary><strong>Can I add AI Chat to my website or docs?</strong></summary>

Yes. AI Chat works on websites and docs platforms that support custom JavaScript. Visitors can get answers from your published knowledge base articles without an account. See the [AI Chat setup guide](https://answerloops.com/docs/product/ai-chat#set-it-up).

</details>

<details>
<summary><strong>Do I need an AI provider account?</strong></summary>

You can start without one on the hosted service. The trial and paid plans include AI usage, which counts work on drafts as well as replies. Included AI usage and automatic reply allowances are measured separately. You can connect a supported provider to keep drafting beyond the included AI usage and pay that provider directly. See [plans and pricing](https://answerloops.com/pricing).

</details>

<details>
<summary><strong>Can I run answerLoops fully self-hosted with my own LLM?</strong></summary>

Yes. It's AGPL-3.0 and ships as a Docker Compose stack. Connect OpenAI, Anthropic, Google Gemini, Groq, Mistral, Ollama, or any OpenAI-compatible endpoint, including a local model.

</details>

<details>
<summary><strong>How do I onboard an AI agent?</strong></summary>

Start with the [agent onboarding guide](https://answerloops.com/docs/integrations/agent-skills). Use the `answerloops-operate` skill with compatible tools, or connect through MCP or the REST API. Create a scoped workspace API key to choose what the agent can access.

</details>

<details>
<summary><strong>Can my own AI agents use answerLoops?</strong></summary>

Yes. Every hosted plan includes MCP and REST API access. Agents can search your knowledge base, read FAQs or tickets, generate answers, and create support tickets within their key’s permissions. Usage limits depend on your plan.

</details>

<details>
<summary><strong>Does answerLoops support MCP?</strong></summary>

Yes. An MCP server at `/api/mcp` lets any MCP-compatible agent search knowledge, read the FAQ digest, list and create tickets, and generate answers. REST, OpenAPI, and a TypeScript SDK expose the same operations. See the [Agent API reference](https://answerloops.com/docs/integrations/agent-api?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=faq).

</details>

<details>
<summary><strong>How much does answerLoops cost?</strong></summary>

The hosted service starts with a 14-day free trial, no card required. If you choose to continue, plans start at $39/mo billed annually ($49/mo billed monthly). Standard pauses automatic answers at its monthly limit, while Pro keeps answering and bills usage past its included replies after each month closes, with an owner-set budget. You can also self-host the AGPL-3.0 application, paying for your own infrastructure and model usage. See [pricing](https://answerloops.com/pricing).

</details>

## Learn more

- [Documentation](https://answerloops.com/docs?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=learn-more)
- [Self-hosting guide](https://answerloops.com/docs/quickstart-self-host?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=learn-more)
- [Agent API and MCP](https://answerloops.com/docs/integrations/mcp?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=learn-more)
- [TypeScript SDK](./packages/agent-sdk/README.md)
- [Chat widget package](./packages/widget/README.md)
- [Architecture guide](./ARCHITECTURE.md)

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) for how to run answerLoops locally, the repository layout, and how to submit a pull request. [Open an issue](https://github.com/answerLoops/answerLoops/issues) to report a bug or request a feature. Keep private support conversations and credentials out of public posts. Report security issues privately through [SECURITY.md](./SECURITY.md).

## License

[AGPL-3.0](./LICENSE). Read it, change it, run it yourself. If you run a modified version as a network service, the AGPL requires you to make that source available to its users. That's a stronger guarantee against a silent closed-source fork than MIT or Apache-2.0, and it's why answerLoops isn't an "open core" product with the real features behind a paid tier. Self-hosting also keeps your community's questions and documentation on infrastructure you control, with no per-resolution pricing.

<div align="center">

[Docs](https://answerloops.com/docs?utm_source=github&utm_medium=readme&utm_campaign=repo&utm_content=footer) · [Get started](#get-started) · [Open an issue](https://github.com/answerLoops/answerLoops/issues)

</div>
