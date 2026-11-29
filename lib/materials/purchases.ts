import { getCostEstimate } from "@/lib/cost-estimate/data";
import { getProjectById } from "@/lib/projects/data";
import { plannedStockDemand } from "./planned-stock";
import { materialStockKey } from "./usage-stock";
import { createClient } from "@/lib/supabase/server";
import type { MaterialPurchase } from "./purchases-model";

export async function listMaterialPurchases(projectId: number): Promise<MaterialPurchase[]> {
  try {
    const client = await createClient();
    const [estimate, project] = await Promise.all([getCostEstimate(projectId, true).catch(() => null), getProjectById(projectId)]);
    const rows: MaterialPurchase[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client
        .from("material_purchases")
        .select("*, deliveries:material_purchase_receipts(*)")
        .eq("project_id", projectId)
        .order("id", { ascending: false })
        .range(from, from + 999);
      if (error) {
        console.error("Could not load material purchases:", error);
        return rows;
      }
      rows.push(...(data ?? []).map((row) => ({ ...row, amount: Number(row.price_amount ?? row.amount) })));
      if (!data || data.length < 1000) {
        const today = new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
        const latest = new Map<string, MaterialPurchase>();
        for (const row of rows) { const key=materialStockKey(row.material_name,row.unit); if (!latest.has(key)) latest.set(key,row); }
        const thresholds = new Map<string,number | null>();
        for (const [key,row] of latest) thresholds.set(key, project && estimate
          ? plannedStockDemand(estimate,row.material_name,row.unit,row.replenishment_days,project.workingDays,project.holidays,today)
          : null);
        return rows.map(row => ({...row, planned_stock_threshold: thresholds.get(materialStockKey(row.material_name,row.unit)) ?? null}));
      }
    }
  } catch (err) {
    console.error("Failed to load material purchases:", err);
    return [];
  }
}
