/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from "express";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";
import dotenv from "dotenv";
import { INITIAL_PRODUCTS } from "./src/data/initialProducts";

// Load environment variables
dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json());

// Files for local persistence on server
const DB_FILE = path.join(process.cwd(), "products_db.json");
const ANALYTICS_FILE = path.join(process.cwd(), "analytics_db.json");
const CONFIG_FILE = path.join(process.cwd(), "admin_config.json");

// Helper to safely read files
function parseDataFile<T>(filePath: string, defaultVal: T): T {
  try {
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath, "utf-8");
      return JSON.parse(data) as T;
    }
  } catch (error) {
    console.error(`Error parsing state file ${filePath}:`, error);
  }
  return defaultVal;
}

// Helper to safely write files
function writeDataFile<T>(filePath: string, data: T): boolean {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
    return true;
  } catch (error) {
    console.error(`Error saving state file ${filePath}:`, error);
    return false;
  }
}

// In-Memory Fallbacks (mirrors disk DBs)
let productsMemory = parseDataFile<any[]>(DB_FILE, []);
if (productsMemory.length === 0) {
  productsMemory = INITIAL_PRODUCTS;
  writeDataFile(DB_FILE, productsMemory);
}
let analyticsMemory = parseDataFile<any[]>(ANALYTICS_FILE, []);
let adminConfigMemory = parseDataFile<any>(CONFIG_FILE, {
  adminPass: "admin123", // Default administrative entry pass
  seoTitle: "Trending Amazon Finds 🔥 | Shop Smart Gadgets",
  seoDescription: "Discover hyper-targeted viral tech gadgets, home hacks, office gear, and creator setups worth buying.",
  seoKeywords: "amazon finds, viral gadgets, smart gadgets, tech finds, home essentials",
  ogImage: "https://images.unsplash.com/photo-1593642632823-8f785ba67e45?auto=format&fit=crop&q=80&w=1200"
});

// Setup Gemini Client lazily to prevent start-up failure if the key is missing.
let aiClient: GoogleGenAI | null = null;
function getAi(): GoogleGenAI {
  if (!aiClient) {
    const key = process.env.GEMINI_API_KEY;
    if (!key) {
      console.warn("GEMINI_API_KEY environment variable is not defined. AI help features will fall back to local generators.");
    }
    aiClient = new GoogleGenAI({
      apiKey: key || "MOCK_KEY",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return aiClient;
}

// ========================
// API ROUTES
// ========================

// 1. Fetch Admin Configuration
app.get("/api/admin/config", (req, res) => {
  const safeConfig = { ...adminConfigMemory };
  delete safeConfig.adminPass; // Never leak admin password!
  res.json(safeConfig);
});

// 2. Fetch Products Catalog (Merging stored products database)
app.get("/api/products", (req, res) => {
  res.json(productsMemory);
});

// 3. Save / Update Products List (Requires admin pin validation header)
app.post("/api/products", (req, res) => {
  const pin = req.headers["authorization"];
  if (pin !== adminConfigMemory.adminPass) {
    return res.status(401).json({ error: "Unauthorized access: Invalid Admin Pin Code" });
  }

  const { products } = req.body;
  if (!Array.isArray(products)) {
    return res.status(400).json({ error: "Invalid payload input. Expected arrays of products" });
  }

  productsMemory = products;
  writeDataFile(DB_FILE, productsMemory);
  res.json({ success: true, message: "Products catalog saved successfully" });
});

// 4. Update Admin SEO & Password configuration
app.post("/api/admin/config", (req, res) => {
  const pin = req.headers["authorization"];
  if (pin !== adminConfigMemory.adminPass) {
    return res.status(401).json({ error: "Unauthorized: Invalid Admin Pin" });
  }

  const { newPass, seoTitle, seoDescription, seoKeywords, ogImage } = req.body;
  
  if (newPass && newPass.trim().length >= 4) {
    adminConfigMemory.adminPass = newPass.trim();
  }
  
  adminConfigMemory.seoTitle = seoTitle || adminConfigMemory.seoTitle;
  adminConfigMemory.seoDescription = seoDescription || adminConfigMemory.seoDescription;
  adminConfigMemory.seoKeywords = seoKeywords || adminConfigMemory.seoKeywords;
  adminConfigMemory.ogImage = ogImage || adminConfigMemory.ogImage;

  writeDataFile(CONFIG_FILE, adminConfigMemory);
  
  const safeConfig = { ...adminConfigMemory };
  delete safeConfig.adminPass;
  res.json({ success: true, config: safeConfig });
});

// 5. Verify Password
app.post("/api/admin/login", (req, res) => {
  const { pin } = req.body;
  if (pin === adminConfigMemory.adminPass) {
    res.json({ success: true });
  } else {
    res.status(401).json({ success: false, error: "Incorrect Admin PIN" });
  }
});

// 6. Track Product Click Event (Pinterest, Instagram, Youtube, Facebook, Direct)
app.post("/api/analytics/click", (req, res) => {
  const { productId, source } = req.body;
  if (!productId || !source) {
    return res.status(400).json({ error: "Missing productId or platform source" });
  }

  const validSources = ["pinterest", "instagram", "youtube", "facebook", "direct"];
  const finalSource = validSources.includes(source) ? source : "direct";

  const newClick = {
    productId,
    source: finalSource,
    timestamp: new Date().toISOString()
  };

  analyticsMemory.push(newClick);
  // Keep only the last 2000 clicks to prevent disk overflow
  if (analyticsMemory.length > 2000) {
    analyticsMemory.shift();
  }
  writeDataFile(ANALYTICS_FILE, analyticsMemory);
  res.json({ success: true });
});

// 7. Get Analytics Aggregation Details
app.get("/api/analytics", (req, res) => {
  const pin = req.query.pin;
  if (pin !== adminConfigMemory.adminPass) {
    return res.status(401).json({ error: "Unauthorized: Pin required to view metrics" });
  }

  const mockProductTitleMap: { [id: string]: string } = {};
  productsMemory.forEach(p => {
    mockProductTitleMap[p.id] = p.title;
  });

  const totalClicks = analyticsMemory.length;
  const clicksByProduct: { [id: string]: number } = {};
  const clicksBySource = {
    pinterest: 0,
    instagram: 0,
    youtube: 0,
    facebook: 0,
    direct: 0
  };

  // Aggressive counting
  analyticsMemory.forEach(c => {
    clicksByProduct[c.productId] = (clicksByProduct[c.productId] || 0) + 1;
    if (c.source in clicksBySource) {
      clicksBySource[c.source as keyof typeof clicksBySource]++;
    } else {
      clicksBySource.direct++;
    }
  });

  // Last 10 clicks for dynamic listing table
  const recentClicks = analyticsMemory
    .slice(-10)
    .reverse()
    .map(c => ({
      productId: c.productId,
      title: mockProductTitleMap[c.productId] || c.productId,
      source: c.source,
      timestamp: c.timestamp
    }));

  // Aggregate clicks over the last 7 days
  const clicksOverTimeMap: { [date: string]: number } = {};
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().split("T")[0];
    clicksOverTimeMap[dateStr] = 0;
  }

  analyticsMemory.forEach(c => {
    const dateStr = c.timestamp.split("T")[0];
    if (dateStr in clicksOverTimeMap) {
      clicksOverTimeMap[dateStr]++;
    }
  });

  const clicksOverTime = Object.keys(clicksOverTimeMap).map(k => ({
    date: k,
    clicks: clicksOverTimeMap[k]
  }));

  res.json({
    totalClicks,
    clicksByProduct,
    clicksBySource,
    recentClicks,
    clicksOverTime
  });
});

// 8. Dynamic AI generator for quick rich copy + SEO
app.post("/api/ai/generate", async (req, res) => {
  const pin = req.headers["authorization"];
  if (pin !== adminConfigMemory.adminPass) {
    return res.status(401).json({ error: "Unauthorized: Invalid pin" });
  }

  const { title, category } = req.body;
  if (!title) {
    return res.status(400).json({ error: "Product title is required to generate content" });
  }

  if (!process.env.GEMINI_API_KEY) {
    // Elegant fallback simulation if no key is supplied
    return res.json({
      shortDescription: `Dynamic high-performance ${title} crafted for modern daily lifestyles and home convenience.`,
      longDescription: `Introducing the premium ${title}. Fully integrated with advanced engineering parameters, sleek minimal interfaces, and high craftsmanship styling, this item fits ${category || "modern workspace"} setups. Robust, lightweight, and engineered with extreme precision, it offers professional-grade features suited for enthusiasts who demand quality in their daily routine.`,
      price: 49.99,
      badge: "Trending",
      tags: ["smart gadgets", "amazon finds", "home essentials"],
      seoTitle: `Premium ${title} | Modern ${category || 'Gadgets'} Reviews`,
      seoDescription: `Comprehensive review of ${title}. Discover smart benefits, pricing, and premium setup specs for high productivity.`,
      seoKeywords: `${title.toLowerCase().replace(/[^a-z0-9 ]/g, '')}, viral gadgets, amazon finds`,
      pinTitle: `You won't believe how useful this is! 🔥`,
      pinDescription: `Check out the ultimate ${title} designed for maximum style and high utility. Must have for clean aesthetic lovers.`
    });
  }

  try {
    const ai = getAi();
    const systemPrompt = `You are an expert luxury copywriter, Amazon affiliate marketing specialist, and SEO Guru.
Generate a structured JSON configuration of high-converting product descriptions, price estimate, high-conversion badge, tag list, custom search-engine optimized title/description/keywords, and Pinterest metadata based on the user's title and category.
Ensure the tone is exciting but minimalist (Apple + Linktree + modern affiliate platform vibe). Avoid generic placeholder fluff. Provide realistic estimates.`;

    const jsonSchema = {
      type: Type.OBJECT,
      properties: {
        shortDescription: { type: Type.STRING, description: "A high-conversion punchy short summary, maximum 15 words" },
        longDescription: { type: Type.STRING, description: "Detailed, beautiful paragraphs highlighting benefits, specs, and lifestyle, around 60-80 words" },
        price: { type: Type.NUMBER, description: "A realistic price estimate (e.g., 29.99 or 129.50) as a float" },
        badge: { type: Type.STRING, description: "Best conversion flag: Trending, Best Seller, Viral, or Must Have" },
        tags: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "4 keywords that users search on Tiktok or Pintrest for this find"
        },
        seoTitle: { type: Type.STRING, description: "SEO Title tag, around 50-60 characters with high-converting search keywords" },
        seoDescription: { type: Type.STRING, description: "Rich search meta-description text, max 150 characters" },
        seoKeywords: { type: Type.STRING, description: "Comma separated list of 5 high traffic keywords" },
        pinTitle: { type: Type.STRING, description: "A highly clickable Pinterest title with emoji, exciting and clickbaity" },
        pinDescription: { type: Type.STRING, description: "A highly clickable Pinterest pin save description explaining why they must save it" }
      },
      required: ["shortDescription", "longDescription", "price", "badge", "tags", "seoTitle", "seoDescription", "seoKeywords", "pinTitle", "pinDescription"]
    };

    const promptText = `Product Title: "${title}"\nProduct Category: "${category || "Viral Finds"}"`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: promptText,
      config: {
        systemInstruction: systemPrompt,
        responseMimeType: "application/json",
        responseSchema: jsonSchema,
        temperature: 0.7
      }
    });

    const parsedJson = JSON.parse(response.text.trim());
    res.json(parsedJson);

  } catch (err: any) {
    console.error("Gemini Generation Error:", err);
    res.status(500).json({ error: "Failed to query Gemini API: " + err.message });
  }
});


// ========================
// SERVER AND VITE STATIC FLOW
// ========================

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    // Integrate Vite as development middleware
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    // Serve static compiled assets in production
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[FULL-STACK ENGINE] Server is actively running on http://localhost:${PORT}`);
  });
}

startServer();
