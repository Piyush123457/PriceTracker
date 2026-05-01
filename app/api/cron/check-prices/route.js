import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { scrapeProduct } from "@/lib/firecrawl";
import { sendPriceDropAlert } from "@/lib/email";

export async function POST(request) {
  try {
    // 🔐 Auth check
    const authHeader = request.headers.get("authorization");
    const cronSecret = process.env.CRON_SECRET;

    if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // 🧠 Supabase (service role)
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    // 📦 Fetch products
    const { data: products, error: productsError } = await supabase
      .from("products")
      .select("*");

    if (productsError) throw productsError;

    // ✅ Handle empty case
    if (!products || products.length === 0) {
      return NextResponse.json({
        success: true,
        message: "No products found",
        results: {
          total: 0,
          updated: 0,
          failed: 0,
          priceChanges: 0,
          alertsSent: 0,
        },
      });
    }

    console.log(`Found ${products.length} products to check`);

    const results = {
      total: products.length,
      updated: 0,
      failed: 0,
      priceChanges: 0,
      alertsSent: 0,
    };

    // 🔁 Process each product
    for (const product of products) {
      try {
        const productData = await scrapeProduct(product.url);

        if (!productData?.currentPrice) {
          results.failed++;
          continue;
        }

        const newPrice = parseFloat(productData.currentPrice);
        const oldPrice = parseFloat(product.current_price);

        // ❗ Prevent NaN crash
        if (isNaN(newPrice) || isNaN(oldPrice)) {
          results.failed++;
          continue;
        }

        // 📝 Update product
        await supabase
          .from("products")
          .update({
            current_price: newPrice,
            currency: productData.currencyCode || product.currency,
            name: productData.productName || product.name,
            image_url: productData.productImageUrl || product.image_url,
            updated_at: new Date().toISOString(),
          })
          .eq("id", product.id);

        // 📉 Price changed
        if (oldPrice !== newPrice) {
          await supabase.from("price_history").insert({
            product_id: product.id,
            price: newPrice,
            currency: productData.currencyCode || product.currency,
          });

          results.priceChanges++;

          // 📧 Send alert if price dropped
          if (newPrice < oldPrice) {
            try {
              const userResponse =
                await supabase.auth.admin.getUserById(product.user_id);

              const user = userResponse?.data?.user;

              if (user?.email) {
                const emailResult = await sendPriceDropAlert(
                  user.email,
                  product,
                  oldPrice,
                  newPrice
                );

                if (emailResult?.success) {
                  results.alertsSent++;
                }
              }
            } catch (emailError) {
              console.error("Email error:", emailError);
            }
          }
        }

        results.updated++;
      } catch (error) {
        console.error(`Error processing product ${product.id}:`, error);
        results.failed++;
      }
    }

    // ✅ FINAL RESPONSE (IMPORTANT)
    return NextResponse.json({
      success: true,
      message: "Price check completed",
      results,
    });
  } catch (error) {
    console.error("Cron job error:", error);

    return NextResponse.json(
      {
        success: false,
        error: error.message || "Something went wrong",
      },
      { status: 500 }
    );
  }
}

// ✅ GET (for testing in browser)
export async function GET() {
  return NextResponse.json({
    message: "Price check endpoint is working. Use POST to trigger.",
  });
}
