# `tano-mcp`

> SPDX-License-Identifier: Apache-2.0

Official top-level CLI launcher for [`@tano.page/mcp`](https://www.npmjs.com/package/@tano.page/mcp), the Tano local Markdown workspace Model Context Protocol (MCP) server.

## Usage

```json
{
  "mcpServers": {
    "tano": {
      "command": "npx",
      "args": ["-y", "tano-mcp", "--workspace", "/path/to/workspace"]
    }
  }
}
```

Or directly via [`@tano.page/mcp`](https://www.npmjs.com/package/@tano.page/mcp):

```powershell
npx -y @tano.page/mcp --workspace /path/to/workspace
```
