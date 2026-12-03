const { z } = require("zod");

const productFields = {
  promo_rule_attributes: [
    "product_ids", "product_min_quantity", "product_category_ids",
    "product_category_min_quantity", "required_purchase_products",
    "required_purchase_product_categories", "maximum_qty_applied_to_products",
    "maximum_qty_applied_to_product_categories", "exclude_product_ids",
    "exclude_product_category_ids", "total_min_exclude_categories_ids",
  ],
  promo_reward_attributes: ["get_product_ids", "get_product_category_ids", "reward_products"],
};

// Called after parsing and, on PATCH, after loading the stored promo type.
function configureGeneralPromo(data, existing) {
  if ((data.promo_type ?? existing?.promo_type) !== "general_promo") return;
  const enteringGeneral = !existing || existing.promo_type !== "general_promo";
  const issues = [];
  const issue = (path, message) => issues.push({ code: "custom", path, message });
  const minimum = data.promo_rule_attributes?.total_min;
  if (minimum != null && (!Number.isFinite(Number(minimum)) || Number(minimum) < 0)) {
    issue(["promo_rule_attributes", "total_min"], "Minimum belanja harus berupa angka minimal 0");
  }
  if (enteringGeneral && data.user_max_claim === undefined) {
    issue(["user_max_claim"], "user_max_claim wajib diisi untuk general promo");
  }
  for (const [section, fields] of Object.entries(productFields)) {
    for (const field of fields) {
      if (data[section]?.[field]?.length) {
        issue([section, field], "General promo tidak menggunakan pilihan produk atau kategori");
      }
    }
  }
  if (data.product_ids?.length) issue(["product_ids"], "General promo tidak menggunakan pilihan produk");
  const reward = data.promo_reward_attributes;
  if (reward?.template !== undefined && reward.template !== "discount_percentage") {
    issue(["promo_reward_attributes", "template"], "General promo menggunakan discount_percentage");
  }
  if (reward?.discount_is_percentage === false) {
    issue(["promo_reward_attributes", "discount_is_percentage"], "Diskon general promo harus berupa persentase");
  }
  if (enteringGeneral || reward?.discount_amount !== undefined) {
    const amount = reward?.discount_amount ?? existing?.promoReward?.discount_amount;
    if (amount == null || !Number.isFinite(Number(amount)) || Number(amount) <= 0 || Number(amount) > 100) {
      issue(["promo_reward_attributes", "discount_amount"], "Persentase diskon harus lebih dari 0 dan maksimal 100");
    }
  }
  const isFree = data.is_free_claim ?? (enteringGeneral ? true : (existing?.is_free_claim ?? true));
  const cost = data.claim_point_cost ?? existing?.claim_point_cost ?? 0;
  if (isFree === false && cost <= 0) {
    issue(["claim_point_cost"], "Biaya poin wajib lebih dari 0 untuk klaim berbayar");
  }
  if (issues.length) throw new z.ZodError(issues);
  if (enteringGeneral || existing?.is_free_claim == null) data.is_free_claim ??= true;
  if (enteringGeneral || reward) {
    data.promo_reward_attributes = {
      ...reward,
      template: "discount_percentage",
      discount_is_percentage: true,
    };
  }
  // Explicitly clear old product restrictions when converting another promo type.
  if (existing && enteringGeneral) {
    for (const [section, fields] of Object.entries(productFields)) {
      data[section] ??= {};
      for (const field of fields) data[section][field] = [];
    }
    data.promo_rule_attributes.product_condition = null;
    data.promo_rule_attributes.product_category_condition = null;
    data.promo_reward_attributes.reward_product_condition = null;
  }
}

module.exports = { configureGeneralPromo };
