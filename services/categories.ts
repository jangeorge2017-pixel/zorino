import type { Database } from "@/lib/database/types";
import { createSupabaseAnonClient } from "@/lib/supabase/server";
import type { Category as CategoryEntity, ServiceResult } from "@/lib/types/entities";
import { cachedWebResponse } from "@/lib/utils/web-response-cache";

type CategoryRow = Database["public"]["Tables"]["categories"]["Row"];

export type Category = CategoryEntity;

const CATEGORY_SELECT =
  "id, slug, name, name_ar, icon, parent_id, sort_order, product_count, is_active";

function toCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    nameAr: row.name_ar,
    icon: row.icon,
    parentId: row.parent_id,
    sortOrder: row.sort_order,
    productCount: row.product_count,
    isActive: row.is_active,
  };
}

export async function getCategories(): Promise<ServiceResult<Category[]>> {
  return cachedWebResponse("categories:active", async () => {
    const supabase = createSupabaseAnonClient();
    if (!supabase) {
      return { data: [], error: "Supabase not configured" };
    }

    const { data, error } = await supabase
      .from("categories")
      .select(CATEGORY_SELECT)
      .eq("is_active", true)
      .order("sort_order")
      .limit(100);

    if (error) return { data: [], error: error.message };

    return {
      data: ((data ?? []) as CategoryRow[]).map(toCategory),
      error: null,
    };
  });
}

export async function getCategoryBySlug(slug: string): Promise<ServiceResult<Category | null>> {
  return cachedWebResponse(`categories:slug:${slug.toLowerCase()}`, async () => {
    const supabase = createSupabaseAnonClient();
    if (!supabase) {
      return { data: null, error: "Supabase not configured" };
    }

    const { data, error } = await supabase
      .from("categories")
      .select(CATEGORY_SELECT)
      .eq("slug", slug)
      .eq("is_active", true)
      .limit(1)
      .maybeSingle();

    if (error) return { data: null, error: error.message };
    if (!data) return { data: null, error: null };

    return { data: toCategory(data as CategoryRow), error: null };
  });
}
