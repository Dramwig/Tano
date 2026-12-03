# License and scope

English | [简体中文](../i18n/zh/license.md) | [繁體中文](../i18n/zh-tw/license.md) | [日本語](../i18n/ja/license.md) | [Español](../i18n/es/license.md) | [Deutsch](../i18n/de/license.md) | [Documentation](../README.md)

Tano's desktop application, browser demo, local MCP server, and shared workspace packages are available under the standard [Apache License 2.0](../../LICENSE) (copyright 九野通衢（深圳）科技有限公司; see [NOTICE](../../NOTICE)). The local product can be built and used without an account.

Apache-2.0 permits use, modification, and redistribution with an express patent license when the copyright, license, and NOTICE attributions are retained. Third-party dependencies and assets keep their own licenses; consult the [third-party notices](THIRD_PARTY_NOTICES.md) and the relevant package license files before distributing a build.

This repository provides local file workflows and optional desktop connections to external calendar and task services. The browser demo stores its data in the browser, while the desktop app works with real workspace folders. Account-based chat (including its UI, state, and preview), hosted workspace synchronization, and collaboration remain outside this repository's scope. Product views can be injected through the [Cloud Extension API](../architecture/cloud-extension.md).
