import dotenv from "dotenv";
dotenv.config();
import mysql from "mysql2/promise";

const apiKey = process.env.STRIPE_SECRET_KEY;
if (!apiKey) { console.error("No STRIPE_SECRET_KEY"); process.exit(1); }

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) { console.error("No DATABASE_URL"); process.exit(1); }

async function stripe(method, path, body) {
  const opts = {
    method,
    headers: { Authorization: `Bearer ${apiKey}` },
  };
  if (body) {
    opts.headers["Content-Type"] = "application/x-www-form-urlencoded";
    opts.body = new URLSearchParams(body).toString();
  }
  const res = await fetch(`https://api.stripe.com/v1/${path}`, opts);
  const data = await res.json();
  if (!res.ok) {
    console.error(`Stripe error ${res.status} on ${method} ${path}:`, JSON.stringify(data, null, 2));
    throw new Error(data.error?.message || "Stripe API error");
  }
  return data;
}

const RANKS = [
  {
    name: "Iron",
    variantGroup: "rank-iron",
    existingMonthly: { product: "prod_ThC3XT06b0eZay", price: "price_1SjnfiFVyhFSRSO3ufdgj6og" },
    existingPermanent: null,
    description: "Rank perk information available at https://craftingforchrist.net/ranks",
    grantCommands: [
      { type: "discord_role", command: "611370800884219916" },
      { type: "minecraft", command: "lp user {{ username }} parent add iron" },
    ],
    revokeCommands: [
      { type: "minecraft", command: "lp user {{ username }} parent remove iron" },
      { type: "discord_role", command: "611370800884219916" },
    ],
    pricing: {
      sixMonth: 1000,
      yearly: 1800,
      permanent: 1000,
    },
    sortBase: 0,
  },
  {
    name: "Gold",
    variantGroup: "rank-gold",
    existingMonthly: { product: "prod_ThC4pxJKTeR9rG", price: "price_1SjngMFVyhFSRSO3DWpRRWad" },
    existingPermanent: { product: "prod_ThC5zG1Z91jZdS", price: "price_1Sjnh1FVyhFSRSO3cu9AoH1f" },
    description: "Rank perk information available at https://craftingforchrist.net/ranks",
    grantCommands: [
      { type: "minecraft", command: "lp user {{ username }} parent add gold" },
      { type: "discord_role", command: "611466753410859008" },
    ],
    revokeCommands: [
      { type: "minecraft", command: "lp user {{ username }} parent remove gold" },
      { type: "discord_role", command: "611466753410859008" },
    ],
    pricing: {
      sixMonth: 2500,
      yearly: 4500,
    },
    sortBase: 10,
  },
  {
    name: "Diamond",
    variantGroup: "rank-diamond",
    existingMonthly: { product: "prod_ThC6I9wmXJY5p9", price: "price_1SjnigFVyhFSRSO39nqDXrQy" },
    existingPermanent: { product: "prod_ThCAMcCU3M3ZU7", price: "price_1SjnmbFVyhFSRSO3Z1JAyYbq" },
    description: "Rank perk information available at https://craftingforchrist.net/ranks",
    grantCommands: [
      { type: "minecraft", command: "lp user {{ username }} parent add diamond" },
      { type: "discord_role", command: "611466842409533440" },
    ],
    revokeCommands: [
      { type: "minecraft", command: "lp user {{ username }} parent remove diamond" },
      { type: "discord_role", command: "611466842409533440" },
    ],
    pricing: {
      sixMonth: 5000,
      yearly: 9000,
    },
    sortBase: 20,
  },
];

async function createProductAndPrice(name, description, amountCents, recurring, imageUrl) {
  const productBody = {
    name,
    description,
  };
  if (imageUrl) productBody["images[0]"] = imageUrl;
  const product = await stripe("POST", "products", productBody);
  console.log(`  Created product: ${product.id} (${name})`);

  const priceBody = {
    product: product.id,
    unit_amount: String(amountCents),
    currency: "aud",
  };
  if (recurring) {
    priceBody["recurring[interval]"] = recurring.interval;
    if (recurring.interval_count > 1) {
      priceBody["recurring[interval_count]"] = String(recurring.interval_count);
    }
  }
  const price = await stripe("POST", "prices", priceBody);
  console.log(`  Created price: ${price.id} ($${amountCents / 100} AUD)`);

  return { productId: product.id, priceId: price.id };
}

async function updateProductMetadata(productId, metadata) {
  const body = {};
  for (const [k, v] of Object.entries(metadata)) {
    body[`metadata[${k}]`] = v;
  }
  await stripe("POST", `products/${productId}`, body);
  console.log(`  Updated metadata on ${productId}`);
}

async function renameProduct(productId, newName) {
  await stripe("POST", `products/${productId}`, { name: newName });
  console.log(`  Renamed ${productId} to "${newName}"`);
}

async function insertCommands(conn, priceId, grantCommands, revokeCommands) {
  let sortOrder = 0;
  for (const cmd of grantCommands) {
    await conn.execute(
      `INSERT INTO webstoreStripeCommands (stripePriceId, action, commandType, commandTemplate, sortOrder)
       VALUES (?, 'grant', ?, ?, ?)`,
      [priceId, cmd.type, cmd.command, sortOrder++]
    );
  }
  sortOrder = 0;
  for (const cmd of revokeCommands) {
    await conn.execute(
      `INSERT INTO webstoreStripeCommands (stripePriceId, action, commandType, commandTemplate, sortOrder)
       VALUES (?, 'revoke', ?, ?, ?)`,
      [priceId, cmd.type, cmd.command, sortOrder++]
    );
  }
  console.log(`  Inserted ${grantCommands.length} grant + ${revokeCommands.length} revoke commands for ${priceId}`);
}

async function upsertItemSettings(conn, priceId, categoryName, sortOrder, visible) {
  const catRows = await conn.execute(
    `SELECT categoryId FROM webstoreCategories WHERE displayName = ? LIMIT 1`,
    [categoryName]
  );
  const categoryId = catRows[0]?.[0]?.categoryId || null;

  await conn.execute(
    `INSERT INTO webstoreItemSettings (stripePriceId, categoryId, categoryManual, visible, sortOrder)
     VALUES (?, ?, 1, ?, ?)
     ON DUPLICATE KEY UPDATE categoryId = VALUES(categoryId), sortOrder = VALUES(sortOrder), visible = VALUES(visible)`,
    [priceId, categoryId, visible ? 1 : 0, sortOrder]
  );
  console.log(`  Upserted item settings for ${priceId} (sort=${sortOrder}, visible=${visible})`);
}

async function main() {
  const conn = await mysql.createConnection(dbUrl);
  console.log("Connected to database.\n");

  // Get the image URL from the existing monthly Iron product to reuse
  const ironProduct = await stripe("GET", `products/${RANKS[0].existingMonthly.product}`);
  const ironImage = ironProduct.images?.[0] || null;
  const goldProduct = await stripe("GET", `products/${RANKS[1].existingMonthly.product}`);
  const goldImage = goldProduct.images?.[0] || null;
  const diamondProduct = await stripe("GET", `products/${RANKS[2].existingMonthly.product}`);
  const diamondImage = diamondProduct.images?.[0] || null;
  const images = [ironImage, goldImage, diamondImage];

  for (let i = 0; i < RANKS.length; i++) {
    const rank = RANKS[i];
    const img = images[i];
    console.log(`\n=== ${rank.name} ===`);

    // 1. Rename existing monthly product (remove "(Subscription)")
    console.log("\n--- Renaming existing monthly ---");
    await renameProduct(rank.existingMonthly.product, rank.name);

    // 2. Set metadata on existing monthly
    console.log("\n--- Setting metadata on existing monthly ---");
    await updateProductMetadata(rank.existingMonthly.product, {
      variant_group: rank.variantGroup,
      variant_label: "Monthly",
    });

    // 3. Update sort order for existing monthly
    console.log("\n--- Updating sort order for monthly ---");
    await upsertItemSettings(conn, rank.existingMonthly.price, "Ranks", rank.sortBase, true);

    // 4. Create 6-month subscription
    console.log("\n--- Creating 6-month subscription ---");
    const sixMonth = await createProductAndPrice(
      `${rank.name} (6 Months)`,
      rank.description,
      rank.pricing.sixMonth,
      { interval: "month", interval_count: 6 },
      img
    );
    await updateProductMetadata(sixMonth.productId, {
      variant_group: rank.variantGroup,
      variant_label: "6 Months",
    });
    await insertCommands(conn, sixMonth.priceId, rank.grantCommands, rank.revokeCommands);
    await upsertItemSettings(conn, sixMonth.priceId, "Ranks", rank.sortBase + 1, true);

    // 5. Create yearly subscription
    console.log("\n--- Creating yearly subscription ---");
    const yearly = await createProductAndPrice(
      `${rank.name} (12 Months)`,
      rank.description,
      rank.pricing.yearly,
      { interval: "year", interval_count: 1 },
      img
    );
    await updateProductMetadata(yearly.productId, {
      variant_group: rank.variantGroup,
      variant_label: "12 Months",
    });
    await insertCommands(conn, yearly.priceId, rank.grantCommands, rank.revokeCommands);
    await upsertItemSettings(conn, yearly.priceId, "Ranks", rank.sortBase + 2, true);

    // 6. Handle permanent
    if (rank.existingPermanent) {
      console.log("\n--- Setting metadata on existing permanent ---");
      await updateProductMetadata(rank.existingPermanent.product, {
        variant_group: rank.variantGroup,
        variant_label: "Permanent",
      });
      await upsertItemSettings(conn, rank.existingPermanent.price, "Ranks", rank.sortBase + 3, true);
    } else if (rank.pricing.permanent) {
      console.log("\n--- Creating permanent (one-time) ---");
      const perm = await createProductAndPrice(
        `${rank.name} (Permanent)`,
        rank.description,
        rank.pricing.permanent,
        null,
        img
      );
      await updateProductMetadata(perm.productId, {
        variant_group: rank.variantGroup,
        variant_label: "Permanent",
      });
      await insertCommands(conn, perm.priceId, rank.grantCommands, rank.revokeCommands);
      await upsertItemSettings(conn, perm.priceId, "Ranks", rank.sortBase + 3, true);
    }
  }

  await conn.end();
  console.log("\n\nDone! All rank variants created.");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
