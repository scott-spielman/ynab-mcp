# ynab-mcp

An MCP server that connects Claude to your [YNAB](https://www.youneedabudget.com) budget. Ask Claude questions like:

> "At the end of last month I had assigned all my money and covered all overspending. Now that I'm at the end of this month, why do I not have enough for next month even though I should have made enough income?"

> "Which categories am I overspending this month and by how much?"

> "Show me all my grocery transactions for April."

## Tools

| Tool | What it does |
|------|--------------|
| `list_budgets` | List budgets and their IDs |
| `get_budget_month` | Full category breakdown for a month — income, assigned, spent, Ready to Assign, overspending |
| `get_months` | Multi-month summary table to spot trends |
| `get_accounts` | All account balances (on-budget and tracking) |
| `get_transactions` | Transaction list for a date range, filterable by category or account |
| `get_categories` | All categories with current balances and IDs |

## Prerequisites

- Node.js 18 or newer
- A YNAB account with a Personal Access Token

### Get your YNAB Personal Access Token

1. Log in to YNAB and go to **Account Settings → Developer Settings**
2. Click **New Token**, give it a name, confirm your password
3. Copy the token — you only see it once

## Setup

```bash
git clone https://github.com/YOUR_USERNAME/ynab-mcp.git
cd ynab-mcp
npm install
npm run build
```

## Configuration

### Claude Code (CLI)

Add to your `~/.claude/settings.json` under `mcpServers`:

```json
{
  "mcpServers": {
    "ynab": {
      "command": "node",
      "args": ["/absolute/path/to/ynab-mcp/dist/index.js"],
      "env": {
        "YNAB_API_TOKEN": "your_token_here"
      }
    }
  }
}
```

Then restart Claude Code and run `/mcp` to verify it connected.

### Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json` (Mac) or
`%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "ynab": {
      "command": "node",
      "args": ["/absolute/path/to/ynab-mcp/dist/index.js"],
      "env": {
        "YNAB_API_TOKEN": "your_token_here"
      }
    }
  }
}
```

Restart Claude Desktop.

### Optional: Pin to a specific budget

If you have multiple budgets, you can set `YNAB_BUDGET_ID` so you don't have to specify it in every query:

```json
"env": {
  "YNAB_API_TOKEN": "your_token_here",
  "YNAB_BUDGET_ID": "your_budget_id_here"
}
```

Get your budget ID by asking Claude: *"List my YNAB budgets"*

## Example questions to ask Claude

- "Compare my March and April budgets — what changed?"
- "Why is my Ready to Assign negative this month?"
- "Show me all income transactions in April"
- "Which categories are overspent and what's the total damage to next month?"
- "How does my spending this month compare to last month?"

## Development

```bash
# Run without building (uses tsx)
YNAB_API_TOKEN=your_token npm run dev

# Build and run
npm run build
YNAB_API_TOKEN=your_token npm start
```

## Notes on YNAB amounts

All amounts in the YNAB API are stored as **milliunits** (thousandths of a currency unit). This server converts them to dollars automatically. A YNAB `activity` value is negative for spending and positive for inflows.

## License

MIT
