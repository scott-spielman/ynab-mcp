import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const API_BASE = "https://api.ynab.com/v1";
const token = process.env.YNAB_API_TOKEN;
const defaultBudgetId = process.env.YNAB_BUDGET_ID ?? "last-used";

if (!token) {
  process.stderr.write("Error: YNAB_API_TOKEN environment variable is required\n");
  process.exit(1);
}

// Convert YNAB milliunits to a dollar string
function mil(n: number): string {
  return (n / 1000).toFixed(2);
}

async function ynab(path: string): Promise<any> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error?.detail ?? `YNAB API error: HTTP ${res.status}`);
  }
  return (await res.json()).data;
}

// Accept "2026-04" or "2026-04-15", always produce "2026-04-01" for month endpoints
function normalizeMonth(month: string): string {
  if (/^\d{4}-\d{2}$/.test(month)) return `${month}-01`;
  return month.slice(0, 7) + "-01";
}

// ---- Output formatters ----
// These produce structured text optimized for Claude to reason about budget data.

function formatBudgets(budgets: any[]): string {
  return (
    "Budgets:\n" +
    budgets
      .map((b) => `  • ${b.name}\n    id: ${b.id}\n    Currency: ${b.currency_format?.iso_code ?? "USD"}`)
      .join("\n")
  );
}

function formatMonth(month: any): string {
  const cats: any[] = month.categories.filter((c: any) => !c.deleted && !c.hidden);

  // Group by category group name
  const groups = new Map<string, any[]>();
  for (const cat of cats) {
    const g: string = cat.category_group_name ?? "Other";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(cat);
  }

  const overspent = cats.filter((c) => c.balance < 0);
  const underfunded = cats.filter((c) => c.goal_under_funded > 0);
  const rta = month.to_be_budgeted;

  let out = `## Budget: ${month.month}\n\n`;
  out += `### Month Summary\n`;
  out += `  Income received:  $${mil(month.income)}\n`;
  out += `  Total assigned:   $${mil(month.budgeted)}\n`;
  out += `  Total activity:  -$${mil(Math.abs(month.activity))}\n`;
  out += `  Ready to Assign:  ${rta >= 0 ? "$" + mil(rta) : "-$" + mil(Math.abs(rta))}${rta < 0 ? "  [OVERASSIGNED]" : ""}\n`;
  if (month.age_of_money != null) out += `  Age of Money:     ${month.age_of_money} days\n`;
  out += "\n";

  if (overspent.length > 0) {
    out += `### [OVERSPENT CATEGORIES — these reduce next month's Ready to Assign]\n`;
    for (const cat of overspent) {
      out += `  ${cat.category_group_name} > ${cat.name}\n`;
      out += `    Assigned: $${mil(cat.budgeted)}  |  Spent: $${mil(Math.abs(cat.activity))}  |  Balance: -$${mil(Math.abs(cat.balance))}\n`;
    }
    const totalOverspent = overspent.reduce((s, c) => s + Math.abs(c.balance), 0);
    out += `  Total overspending: -$${mil(totalOverspent)}\n\n`;
  }

  if (underfunded.length > 0) {
    out += `### [UNDERFUNDED GOALS]\n`;
    for (const cat of underfunded) {
      const pct = cat.goal_percentage_complete ?? 0;
      out += `  ${cat.category_group_name} > ${cat.name}: ${pct}% funded, needs $${mil(cat.goal_under_funded)} more\n`;
    }
    out += "\n";
  }

  out += `### All Categories\n`;
  for (const [groupName, groupCats] of groups.entries()) {
    out += `\n  [${groupName}]\n`;
    for (const cat of groupCats) {
      const flag = cat.balance < 0 ? " [OVERSPENT]" : "";
      out += `    ${cat.name}\n`;
      out += `      assigned $${mil(cat.budgeted)}  spent $${mil(Math.abs(cat.activity))}  balance $${mil(cat.balance)}${flag}\n`;
      if (cat.goal_type) {
        out += `      Goal (${cat.goal_type}): ${cat.goal_percentage_complete ?? 0}% complete`;
        if (cat.goal_under_funded > 0) out += `  needs $${mil(cat.goal_under_funded)} more`;
        out += "\n";
      }
      if (cat.id) out += `      id: ${cat.id}\n`;
    }
  }

  return out;
}

function formatMonthSummaries(months: any[]): string {
  const sorted = [...months].filter((m) => !m.deleted).sort((a, b) => a.month.localeCompare(b.month));
  let out = "## Monthly Summaries\n\n";
  out += `${"Month".padEnd(12)}| ${"Income".padStart(11)} | ${"Assigned".padStart(11)} | ${"Spent".padStart(11)} | Ready to Assign\n`;
  out += `${"-".repeat(12)}|${"-".repeat(13)}|${"-".repeat(13)}|${"-".repeat(13)}|${"-".repeat(17)}\n`;
  for (const m of sorted) {
    const rta = m.to_be_budgeted;
    const rtaStr = (rta >= 0 ? "$" + mil(rta) : "-$" + mil(Math.abs(rta))).padStart(16);
    out += `${m.month.padEnd(12)}| $${mil(m.income).padStart(10)} | $${mil(m.budgeted).padStart(10)} | $${mil(Math.abs(m.activity)).padStart(10)} |${rtaStr}\n`;
  }
  return out;
}

function formatAccounts(accounts: any[]): string {
  const active = accounts.filter((a) => !a.deleted && !a.closed);
  const onBudget = active.filter((a) => a.on_budget);
  const offBudget = active.filter((a) => !a.on_budget);

  let out = "## Accounts\n\n";

  if (onBudget.length > 0) {
    out += "### On-Budget Accounts (these fund your budget)\n";
    let total = 0;
    for (const a of onBudget) {
      out += `  ${a.name} (${a.type}): $${mil(a.balance)}`;
      if (a.uncleared_balance !== 0) out += `  (uncleared: $${mil(a.uncleared_balance)})`;
      out += `\n    id: ${a.id}\n`;
      total += a.balance;
    }
    out += `  TOTAL ON-BUDGET: $${mil(total)}\n\n`;
  }

  if (offBudget.length > 0) {
    out += "### Off-Budget / Tracking Accounts\n";
    for (const a of offBudget) {
      out += `  ${a.name} (${a.type}): $${mil(a.balance)}\n    id: ${a.id}\n`;
    }
  }

  return out;
}

function formatTransactions(transactions: any[], beforeDate?: string): string {
  let txns: any[] = transactions.filter((t) => !t.deleted);
  if (beforeDate) txns = txns.filter((t) => t.date <= beforeDate);
  txns.sort((a, b) => b.date.localeCompare(a.date));

  if (txns.length === 0) return "No transactions found for the specified criteria.";

  const totalInflow = txns.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0);
  const totalOutflow = txns.filter((t) => t.amount < 0).reduce((s, t) => s + t.amount, 0);

  let out = `## Transactions (${txns.length})\n`;
  out += `Total inflow: $${mil(totalInflow)}  |  Total outflow: -$${mil(Math.abs(totalOutflow))}\n\n`;

  for (const t of txns) {
    const amt = t.amount >= 0 ? `+$${mil(t.amount)}` : `-$${mil(Math.abs(t.amount))}`;
    const payee = (t.payee_name ?? "—").substring(0, 30);
    const cat = (t.category_name ?? "Uncategorized").substring(0, 30);
    out += `${t.date}  ${amt.padStart(12)}  ${payee.padEnd(30)}  ${cat.padEnd(30)}  ${t.account_name}`;
    if (t.memo) out += `  [${t.memo}]`;
    out += "\n";

    if (t.subtransactions?.length > 0) {
      for (const sub of t.subtransactions) {
        const subAmt = sub.amount >= 0 ? `+$${mil(sub.amount)}` : `-$${mil(Math.abs(sub.amount))}`;
        out += `           ${subAmt.padStart(12)}    ↳ ${(sub.category_name ?? "Uncategorized").padEnd(30)}`;
        if (sub.memo) out += `  [${sub.memo}]`;
        out += "\n";
      }
    }
  }

  return out;
}

function formatCategories(groups: any[]): string {
  let out = "## Categories (current state)\n\n";
  for (const group of groups) {
    if (group.deleted || group.hidden) continue;
    const cats = group.categories.filter((c: any) => !c.deleted && !c.hidden);
    if (cats.length === 0) continue;
    out += `[${group.name}]\n`;
    for (const cat of cats) {
      const flag = cat.balance < 0 ? "  [OVERSPENT]" : "";
      out += `  ${cat.name}: assigned $${mil(cat.budgeted)}  spent $${mil(Math.abs(cat.activity))}  balance $${mil(cat.balance)}${flag}\n`;
      out += `    id: ${cat.id}\n`;
    }
    out += "\n";
  }
  return out;
}

// ---- MCP Server ----

const server = new Server(
  { name: "ynab-mcp", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "list_budgets",
      description:
        "List all YNAB budgets with their IDs and currency. Call this first if you need a budget_id for other tools.",
      inputSchema: { type: "object" as const, properties: {} },
    },
    {
      name: "get_budget_month",
      description:
        "Get the complete budget picture for a single month: income received, total assigned, total spending, " +
        "Ready to Assign balance, and every category with its assigned/spent/balance amounts. " +
        "Flags overspent categories (they reduce next month's Ready to Assign) and underfunded goals. " +
        "This is the primary tool for diagnosing why a budget doesn't balance — call it for both the prior month " +
        "and the current month to compare.",
      inputSchema: {
        type: "object" as const,
        properties: {
          month: {
            type: "string",
            description: "Month in YYYY-MM format, e.g. '2026-04' for April 2026",
          },
          budget_id: {
            type: "string",
            description: "Budget ID from list_budgets. Omit to use your last-used budget.",
          },
        },
        required: ["month"],
      },
    },
    {
      name: "get_months",
      description:
        "Get a high-level summary table of all months: income, assigned, spending, and Ready to Assign per month. " +
        "Use to spot multi-month trends or find when a budget shortfall started.",
      inputSchema: {
        type: "object" as const,
        properties: {
          budget_id: {
            type: "string",
            description: "Budget ID. Omit to use your last-used budget.",
          },
        },
      },
    },
    {
      name: "get_accounts",
      description:
        "Get all account balances split into on-budget (funds your categories) and off-budget/tracking. " +
        "Useful for verifying total cash on hand matches what YNAB's budget reflects.",
      inputSchema: {
        type: "object" as const,
        properties: {
          budget_id: {
            type: "string",
            description: "Budget ID. Omit to use your last-used budget.",
          },
        },
      },
    },
    {
      name: "get_transactions",
      description:
        "Get transactions for a date range, optionally filtered by category or account. " +
        "Use to investigate specific spending (e.g. 'show me all grocery transactions this month') " +
        "or verify income deposits arrived. Category IDs and account IDs come from get_categories / get_accounts.",
      inputSchema: {
        type: "object" as const,
        properties: {
          since_date: {
            type: "string",
            description: "Start date inclusive, YYYY-MM-DD",
          },
          before_date: {
            type: "string",
            description: "End date inclusive, YYYY-MM-DD (optional)",
          },
          category_id: {
            type: "string",
            description: "Limit to one category (optional). Get IDs from get_categories.",
          },
          account_id: {
            type: "string",
            description: "Limit to one account (optional). Get IDs from get_accounts.",
          },
          budget_id: {
            type: "string",
            description: "Budget ID. Omit to use your last-used budget.",
          },
        },
        required: ["since_date"],
      },
    },
    {
      name: "get_categories",
      description:
        "Get all budget categories with their current assigned/spent/balance and category IDs. " +
        "Use the IDs with get_transactions to drill into a specific category's transaction history.",
      inputSchema: {
        type: "object" as const,
        properties: {
          budget_id: {
            type: "string",
            description: "Budget ID. Omit to use your last-used budget.",
          },
        },
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const a = (args ?? {}) as Record<string, string>;
  const budgetId = a.budget_id ?? defaultBudgetId;

  try {
    switch (name) {
      case "list_budgets": {
        const data = await ynab("/budgets?include_accounts=false");
        return { content: [{ type: "text", text: formatBudgets(data.budgets) }] };
      }

      case "get_budget_month": {
        const month = normalizeMonth(a.month);
        const data = await ynab(`/budgets/${budgetId}/months/${month}`);
        return { content: [{ type: "text", text: formatMonth(data.month) }] };
      }

      case "get_months": {
        const data = await ynab(`/budgets/${budgetId}/months`);
        return { content: [{ type: "text", text: formatMonthSummaries(data.months) }] };
      }

      case "get_accounts": {
        const data = await ynab(`/budgets/${budgetId}/accounts`);
        return { content: [{ type: "text", text: formatAccounts(data.accounts) }] };
      }

      case "get_transactions": {
        let path: string;
        if (a.category_id) {
          path = `/budgets/${budgetId}/categories/${a.category_id}/transactions?since_date=${a.since_date}`;
        } else if (a.account_id) {
          path = `/budgets/${budgetId}/accounts/${a.account_id}/transactions?since_date=${a.since_date}`;
        } else {
          path = `/budgets/${budgetId}/transactions?since_date=${a.since_date}`;
        }
        const data = await ynab(path);
        const txns: any[] = data.transactions ?? [];
        return { content: [{ type: "text", text: formatTransactions(txns, a.before_date) }] };
      }

      case "get_categories": {
        const data = await ynab(`/budgets/${budgetId}/categories`);
        return { content: [{ type: "text", text: formatCategories(data.category_groups) }] };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (err: any) {
    return {
      content: [{ type: "text", text: `Error: ${err.message}` }],
      isError: true,
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
