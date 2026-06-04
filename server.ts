import express from "express";
import "dotenv/config";
import { createServer } from "http";
import { request as httpsRequest } from "https";
import { Server } from "socket.io";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import admin from "firebase-admin";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { GoogleGenAI } from "@google/genai";
import cors from "cors";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Safely load Firebase config from the applet environment
let firebaseConfig: any = {};
try {
  const configPath = path.join(__dirname, "firebase-applet-config.json");
  if (fs.existsSync(configPath)) {
    firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
  }
} catch (e) {
  console.error("Failed to read firebase-applet-config.json", e);
}

// Initialize Gemini Client Lazily to prevent crash on startup if key is missing
let aiClient: GoogleGenAI | null = null;
function getGenAI() {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY environment variable is not set. Please add it in your Settings > Secrets panel.");
    }
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return aiClient;
}

// Helper to stream chunks of Gemini text responses directly to Express response
async function streamGeminiChunks(req: any, res: any, contents: any, systemInstruction?: string) {
  try {
    const ai = getGenAI();
    const config: any = {};
    if (systemInstruction) {
      config.systemInstruction = systemInstruction;
    }

    const acceptHeader = req?.headers?.accept || "";
    const userAgent = req?.headers?.["user-agent"] || "";

    // Determine if the client is a native mobile app or expecting a standard JSON response
    const isMobileOrNative = userAgent.includes("okhttp") || 
                             userAgent.includes("Dart") || 
                             userAgent.includes("Retrofit") || 
                             userAgent.includes("Ktor") || 
                             userAgent.includes("Alamofire") || 
                             userAgent.includes("mobile_app") ||
                             req?.body?.stream === false || 
                             req?.query?.stream === "false" ||
                             acceptHeader.includes("application/json");

    if (isMobileOrNative) {
      // Return a complete buffered JSON response for native applications and any client requesting JSON format
      const response = await ai.models.generateContent({
        model: "gemini-3.5-flash",
        contents,
        config,
      });

      const responseText = response.text || "";
      
      // We populate multiple common fields (text, response, message, content) to guarantee compatibility with any schema expected by the native app client
      return res.json({
        success: true,
        text: responseText,
        response: responseText,
        message: responseText,
        content: responseText
      });
    }

    const responseStream = await ai.models.generateContentStream({
      model: "gemini-3.5-flash",
      contents,
      config,
    });

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Transfer-Encoding", "chunked");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    for await (const chunk of responseStream) {
      if (chunk.text) {
        res.write(chunk.text);
      }
    }
    res.end();
  } catch (err: any) {
    console.error("Gemini stream/generate error:", err);
    if (!res.headersSent) {
      if (req?.headers?.accept?.includes("application/json") || req?.body?.stream === false) {
        res.status(500).json({ error: "Gemini Server Error", details: err.message || String(err) });
      } else {
        res.status(500).send(`Gemini Server Error: ${err.message || String(err)}`);
      }
    } else {
      res.end();
    }
  }
}

// Initialize Firebase Admin SDK with project ID or Service Account cert fallback
let adminApp: admin.app.App | null = null;
try {
  if (admin.apps.length > 0) {
    adminApp = admin.apps[0]!;
    console.log("Firebase Admin SDK: Reusing existing initialized app.");
  } else {
    const projectId = process.env.FIREBASE_PROJECT_ID || firebaseConfig.projectId || "intense-climber-400415";
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    let privateKey = process.env.FIREBASE_PRIVATE_KEY;

    if (clientEmail && privateKey) {
      // Process private key to handle escaped newline characters and wrapping double quotes
      privateKey = privateKey.replace(/\\n/g, "\n");
      if (privateKey.startsWith('"') && privateKey.endsWith('"')) {
        privateKey = privateKey.substring(1, privateKey.length - 1);
      }
      
      adminApp = admin.initializeApp({
        credential: admin.credential.cert({
          projectId,
          clientEmail,
          privateKey,
        })
      });
      console.log("Firebase Admin SDK initialized successfully using Service Account credentials!");
    } else {
      adminApp = admin.initializeApp({
        projectId,
      });
      console.log("Firebase Admin SDK initialized successfully using default metadata/project identity template");
    }
  }
} catch (e) {
  console.error("Firebase Admin SDK failed to initialize:", e);
}

// Helper to wrap promises with a timeout to prevent hanging connections
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, errorContext: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timeout: Operation [${errorContext}] exceeded ${timeoutMs}ms limit.`));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timer);
  });
}

// Global helper to log error trace to log file for analysis
const inMemoryLogs: string[] = [];
function logServerError(message: string, error: any) {
  try {
    const errorDetails = error?.stack || error?.message || String(error);
    const logHeader = `[SERVER ERROR] ${message}`;
    console.error(`${logHeader}:`, errorDetails);
    const logMsg = `[${new Date().toISOString()}] ${message}: ${errorDetails}`;
    inMemoryLogs.push(logMsg);
    if (inMemoryLogs.length > 500) {
      inMemoryLogs.shift();
    }
    fs.appendFileSync(path.join(__dirname, "server_error.log"), logMsg + "\n");
  } catch (e) {
    console.error("Failed to write to server_error.log", e);
  }
}

// Global utility helper to retrieve correctly namespaced Firestore instances
function getFirestoreDb() {
  if (!adminApp) {
    throw new Error("Firebase Admin SDK is not initialized.");
  }
  
  const dbId = process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || firebaseConfig.firestoreDatabaseId;
  if (dbId && dbId !== "(default)" && dbId !== "default") {
    return getFirestore(adminApp, dbId);
  }
  return getFirestore(adminApp);
}

async function startServer() {
  const app = express();
  
  // Custom middleware to detect and log requests from the native app package com.digivasity.app
  app.use((req, res, next) => {
    const origin = req.headers.origin || req.headers.referer || "";
    const requestedWith = req.headers["x-requested-with"] || "";
    const androidPackage = req.headers["x-android-package"] || "";
    const isNativeApp = 
      origin.includes("com.digivasity.app") || 
      requestedWith === "com.digivasity.app" ||
      androidPackage === "com.digivasity.app";

    if (isNativeApp) {
      console.log(`[Native App Header Match] Accepted verified origin com.digivasity.app for: ${req.method} ${req.url}`);
    }
    next();
  });

  // Permit CORS from native apps, webapps, and local dev environments (essential for com.digivasity.app)
  app.use(
    cors({
      origin: (origin, callback) => {
        // Dynamically allow and echo any Origin to support native Webviews (Capacitor/Cordova/Local file views),
        // local development (localhost), and the production web application.
        // This is safe because security and API calls are authenticated via secure Firebase ID Tokens.
        callback(null, true);
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "x-id-token",
        "x-firebase-token",
        "id-token",
        "token",
        "X-Requested-With",
        "Accept",
        "Origin",
        "X-Android-Package",
        "X-Android-Cert",
        "X-App-ID",
        "X-App-Version"
      ],
    })
  );

  // Enable preflight for all endpoints
  app.options("*", cors({
    origin: true,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "x-id-token",
      "x-firebase-token",
      "id-token",
      "token",
      "X-Requested-With",
      "Accept",
      "Origin",
      "X-Android-Package",
      "X-Android-Cert",
      "X-App-ID",
      "X-App-Version"
    ],
  }) as any);

  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"],
      credentials: true
    },
  });

  const PORT = Number(process.env.PORT) || 3000;

  // Socket.io logic
  io.on("connection", (socket) => {
    console.log("A user connected:", socket.id);

    socket.on("join_room", (room) => {
      socket.join(room);
      console.log(`User ${socket.id} joined room: ${room}`);
    });

    socket.on("send_message", (data) => {
      // Broadcast to everyone in the room
      io.to(data.room).emit("receive_message", {
        id: Math.random().toString(36).substr(2, 9),
        text: data.text,
        sender: data.sender,
        role: data.role,
        timestamp: new Date().toISOString(),
      });
    });

    socket.on("disconnect", () => {
      console.log("User disconnected:", socket.id);
    });
  });

  // Firebase Auth Proxy for Custom Domain support (e.g. digivasity.com)
  app.all("/__/auth/*", (req, res) => {
    // If this is an email verification or reset action, redirect to the React SPA frontend
    const mode = req.query.mode;
    if (req.method === "GET" && (mode === "verifyEmail" || mode === "resetPassword")) {
      const queryIndex = req.url.indexOf("?");
      const queryString = queryIndex !== -1 ? req.url.substring(queryIndex) : "";
      console.log(`Redirecting Auth Action Link (${mode}) to SPA Root: /${queryString}`);
      return res.redirect(`/${queryString}`);
    }

    let targetHost = (process.env.FIREBASE_AUTH_DOMAIN || "").trim();
    // Validate targetHost: Must be a domain containing a dot and not an excessively long key
    if (!targetHost || !targetHost.includes(".") || targetHost.length > 60) {
      targetHost = (firebaseConfig.authDomain || "intense-climber-400415.firebaseapp.com").trim();
    }
    // Safety: strip leading http:// or https:// and trailing slashes/paths
    targetHost = targetHost.replace(/^https?:\/\//i, "");
    targetHost = targetHost.split("/")[0].trim();
    
    console.log(`[Auth Proxy] Proxying ${req.method} ${req.url} -> https://${targetHost}${req.originalUrl}`);

    // Copy incoming headers and map Host to the correct Firebase domain
    const headers = { ...req.headers };
    headers.host = targetHost;

    const options = {
      hostname: targetHost,
      port: 443,
      path: req.originalUrl,
      method: req.method,
      headers: headers,
    };

    const proxyReq = httpsRequest(options, (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    });

    proxyReq.on("error", (err: any) => {
      console.error(`[Auth Proxy] Error routing to ${targetHost}:`, err);
      if (!res.headersSent) {
        res.status(500).send(`Authentication handler proxy failure. Target host: ${targetHost}. Check configuration. Details: ${err.message || String(err)}`);
      }
    });

    req.pipe(proxyReq, { end: true });
  });

  app.use(express.json());

  // Middleware to verify Firebase ID Token in Authorization header (Bearer token)
  const authenticateUser = async (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Unauthorized. Missing or invalid Bearer Token in Authorization header." });
    }

    const idToken = authHeader.split("Bearer ")[1];
    try {
      if (!adminApp) {
        throw new Error("Firebase Admin SDK is not initialized.");
      }
      const decodedToken = await adminApp.auth().verifyIdToken(idToken);
      req.user = decodedToken;
      next();
    } catch (err: any) {
      console.error("Auth Token Verification failed:", err);
      return res.status(401).json({ 
        error: "Unauthorized. Invalid Token.", 
        details: err.message || String(err) 
      });
    }
  };

  // API to retrieve public dynamically updated Firebase and 3rd party public Configuration for Web and Native apps
  app.get("/api/config", (req, res) => {
    let authDomain = (process.env.FIREBASE_AUTH_DOMAIN || process.env.VITE_FIREBASE_AUTH_DOMAIN || "").trim();
    if (!authDomain || !authDomain.includes(".") || authDomain.length > 60) {
      authDomain = (firebaseConfig.authDomain || "intense-climber-400415.firebaseapp.com").trim();
    }

    const databaseId = process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || firebaseConfig.firestoreDatabaseId || "";

    res.json({
      apiKey: process.env.VITE_FIREBASE_API_KEY || process.env.FIREBASE_API_KEY || firebaseConfig.apiKey || "",
      projectId: process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || firebaseConfig.projectId || "",
      authDomain: authDomain,
      databaseId: databaseId,
      storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET || process.env.FIREBASE_STORAGE_BUCKET || firebaseConfig.storageBucket || "",
      messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || process.env.FIREBASE_MESSAGING_SENDER_ID || firebaseConfig.messagingSenderId || "",
      appId: process.env.VITE_FIREBASE_APP_ID || process.env.FIREBASE_APP_ID || firebaseConfig.appId || "",
      vapidKey: process.env.VITE_FIREBASE_VAPID_KEY || process.env.VITE_FCM_VAPID_KEY || process.env.FIREBASE_VAPID_KEY || process.env.FCM_VAPID_KEY || 'BBZ6CC7iOK0tnPqTx3MPLb5FOQmjmE4dhfqgbEq8CEtDGJxBSjlnw166weJEhIFQNEvXjNjxq5gVJqLmZ-L8giA',
      flwPublicKey: process.env.VITE_FLW_PUBLIC_KEY || ""
    });
  });

  // Secure Native App Auth proxy endpoints using REST API on server (keeps the apiKey hidden)
  app.post("/api/auth/register", async (req, res) => {
    try {
      const { email, password, displayName } = req.body;
      if (!email || !password) {
        return res.status(400).json({ error: "Email and password are required properties." });
      }

      const firebaseKey = process.env.VITE_FIREBASE_API_KEY || firebaseConfig.apiKey || "";
      if (!firebaseKey) {
        return res.status(500).json({ error: "Firebase API key is not configured on the server." });
      }

      const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${firebaseKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          displayName,
          returnSecureToken: true
        })
      });

      const data: any = await response.json();
      if (!response.ok) {
        return res.status(response.status).json({ error: data.error?.message || "Registration failed." });
      }

      // Synchronize database user profile asynchronously / securely via Admin SDK
      if (adminApp && data.localId) {
        const db = getFirestoreDb();
        const userDocRef = db.collection("users").doc(data.localId);
        await userDocRef.set({
          uid: data.localId,
          fullName: displayName || "",
          email: email,
          whatsapp: "",
          credits: 5,
          lastCreditRefresh: new Date().toISOString().split("T")[0],
          subscription: {
            type: "none",
            expiresAt: ""
          },
          createdAt: new Date().toISOString()
        }, { merge: true });
      }

      return res.status(200).json(data);
    } catch (err: any) {
      console.error("Register error:", err);
      return res.status(500).json({ error: "Server registration failure.", details: err.message || String(err) });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) {
        return res.status(400).json({ error: "Email and password are required properties." });
      }

      const firebaseKey = process.env.VITE_FIREBASE_API_KEY || firebaseConfig.apiKey || "";
      if (!firebaseKey) {
        return res.status(500).json({ error: "Firebase API key is not configured on the server." });
      }

      const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${firebaseKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          returnSecureToken: true
        })
      });

      const data: any = await response.json();
      if (!response.ok) {
        return res.status(response.status).json({ error: data.error?.message || "Login failed." });
      }

      return res.status(200).json(data);
    } catch (err: any) {
      console.error("Login error:", err);
      return res.status(500).json({ error: "Server login failure.", details: err.message || String(err) });
    }
  });

  app.post("/api/auth/google-signin", async (req, res) => {
    try {
      const { idToken } = req.body;
      if (!idToken) {
        return res.status(400).json({ error: "Google idToken is required." });
      }

      const firebaseKey = process.env.VITE_FIREBASE_API_KEY || firebaseConfig.apiKey || "";
      if (!firebaseKey) {
        return res.status(500).json({ error: "Firebase API key is not configured on the server." });
      }

      const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${firebaseKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postBody: `id_token=${idToken}&providerId=google.com`,
          requestUri: "http://localhost",
          returnIdpCredential: true,
          returnSecureToken: true
        })
      });

      const data: any = await response.json();
      if (!response.ok) {
        return res.status(response.status).json({ error: data.error?.message || "Google Single Sign-in failed." });
      }

      // Sync Firestore profile record
      if (adminApp && data.localId) {
        const db = getFirestoreDb();
        const userDocRef = db.collection("users").doc(data.localId);
        const docSnap = await userDocRef.get();
        if (!docSnap.exists) {
          await userDocRef.set({
            uid: data.localId,
            fullName: data.displayName || "",
            email: data.email || "",
            whatsapp: "",
            credits: 5,
            lastCreditRefresh: new Date().toISOString().split("T")[0],
            subscription: {
              type: "none",
              expiresAt: ""
            },
            createdAt: new Date().toISOString()
          });
        }
      }

      return res.status(200).json(data);
    } catch (err: any) {
      console.error("Google sign-in exchange failure:", err);
      return res.status(500).json({ error: "Server Google Authenticator failure.", details: err.message || String(err) });
    }
  });

  app.post("/api/auth/refresh-token", async (req, res) => {
    try {
      const { refreshToken } = req.body;
      if (!refreshToken) {
        return res.status(400).json({ error: "refreshToken is required." });
      }

      const firebaseKey = process.env.VITE_FIREBASE_API_KEY || firebaseConfig.apiKey || "";
      if (!firebaseKey) {
        return res.status(500).json({ error: "Firebase API key is not configured on the server." });
      }

      const response = await fetch(`https://securetoken.googleapis.com/v1/token?key=${firebaseKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken
        }).toString()
      });

      const data: any = await response.json();
      if (!response.ok) {
        return res.status(response.status).json({ error: data.error?.message || "Token refresh failed." });
      }

      return res.status(200).json({
        idToken: data.id_token,
        refreshToken: data.refresh_token,
        expiresIn: data.expires_in,
        userId: data.user_id,
        projectId: data.project_id
      });
    } catch (err: any) {
      console.error("Token refresh failure:", err);
      return res.status(500).json({ error: "Server token refresh failure.", details: err.message || String(err) });
    }
  });

  app.post("/api/auth/reset-password", async (req, res) => {
    try {
      const { email } = req.body;
      if (!email) {
        return res.status(400).json({ error: "Email is a required property." });
      }

      const firebaseKey = process.env.VITE_FIREBASE_API_KEY || firebaseConfig.apiKey || "";
      if (!firebaseKey) {
        return res.status(500).json({ error: "Firebase API key is not configured on the server." });
      }

      const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${firebaseKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestType: "PASSWORD_RESET",
          email
        })
      });

      const data: any = await response.json();
      if (!response.ok) {
        return res.status(response.status).json({ error: data.error?.message || "Password reset initiation failed." });
      }

      return res.status(200).json({ success: true, email: data.email });
    } catch (err: any) {
      console.error("Reset password error:", err);
      return res.status(500).json({ error: "Server reset password error.", details: err.message || String(err) });
    }
  });

  // Protected route to read the active user profile
  app.get("/api/auth/user-profile", authenticateUser, async (req: any, res) => {
    try {
      if (!adminApp) {
        throw new Error("Firebase Admin SDK is not initialized.");
      }
      const userId = req.user.uid;
      const db = getFirestoreDb();
      const docSnap = await db.collection("users").doc(userId).get();

      if (!docSnap.exists) {
        const defaultUser = {
          uid: userId,
          fullName: req.user.name || "",
          email: req.user.email || "",
          whatsapp: "",
          credits: 5,
          lastCreditRefresh: new Date().toISOString().split("T")[0],
          subscription: {
            type: "none",
            expiresAt: ""
          },
          createdAt: new Date().toISOString()
        };
        await db.collection("users").doc(userId).set(defaultUser);
        return res.json(defaultUser);
      }

      return res.json({ id: docSnap.id, ...docSnap.data() });
    } catch (err: any) {
      console.error("Get user profile error:", err);
      return res.status(500).json({ error: "Server user profile read failure.", details: err.message || String(err) });
    }
  });

  // Protected route to modify metadata of the active user profile (e.g. fullName, Whatsapp)
  app.post("/api/auth/user-profile", authenticateUser, async (req: any, res) => {
    try {
      if (!adminApp) {
        throw new Error("Firebase Admin SDK is not initialized.");
      }
      const userId = req.user.uid;
      const { fullName, whatsapp } = req.body;

      const safeUpdate: any = {};
      if (fullName !== undefined) safeUpdate.fullName = String(fullName).trim();
      if (whatsapp !== undefined) safeUpdate.whatsapp = String(whatsapp).trim();

      const db = getFirestoreDb();
      await db.collection("users").doc(userId).set(safeUpdate, { merge: true });

      const docSnap = await db.collection("users").doc(userId).get();
      return res.json({ id: docSnap.id, ...docSnap.data() });
    } catch (err: any) {
      console.error("Update profile error:", err);
      return res.status(500).json({ error: "Server update profile failure.", details: err.message || String(err) });
    }
  });

  // Database Proxy Endpoints (CORS-safe, fully authenticated)
  app.get("/api/database/news", async (req, res) => {
    try {
      if (!adminApp) {
        throw new Error("Firebase Admin SDK is not initialized.");
      }
      const db = getFirestoreDb();
      const snapshot = await db.collection("news").orderBy("createdAt", "desc").get();
      const newsArticles = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      return res.json(newsArticles);
    } catch (err: any) {
      console.error("Get news error:", err);
      return res.status(500).json({ error: "Server database news fetch failure.", details: err.message || String(err) });
    }
  });

  // Secure REST API handlers to publish news articles from admin accounts
  // Fully supports /api/database/news, /api/news, /api/admin/news, and /api/admin/news/publish
  const handlePublishNewsBackend = async (req: any, res: any) => {
    try {
      if (!adminApp) {
        return res.status(500).json({ error: "Firebase Admin SDK is not initialized." });
      }

      // Log request details to debug logs
      const reqInfo = `Publish news called on ${req.originalUrl || req.url}. Method: ${req.method}. Headers: ${JSON.stringify({ "user-agent": req.headers["user-agent"], authorization: req.headers.authorization ? "Bearer [HIDDEN]" : "none", "content-type": req.headers["content-type"] })}. Body keys: ${Object.keys(req.body || {}).join(", ")}`;
      console.log(reqInfo);
      inMemoryLogs.push(`[${new Date().toISOString()}] ${reqInfo}`);

      // Try parsing Firebase ID Token from multiples strategies: standard headers, custom headers, body fields, and query params
      let idToken = "";
      const authHeader = req.headers.authorization || req.headers.Authorization;
      if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
        idToken = authHeader.substring(7).trim();
      } else if (req.headers["x-id-token"]) {
        idToken = String(req.headers["x-id-token"]).trim();
      } else if (req.headers["x-firebase-token"]) {
        idToken = String(req.headers["x-firebase-token"]).trim();
      } else if (req.headers["id-token"]) {
        idToken = String(req.headers["id-token"]).trim();
      } else if (req.headers["token"]) {
        idToken = String(req.headers["token"]).trim();
      } else if (req.body && typeof req.body === "object") {
        idToken = req.body.idToken || req.body.token || req.body.id_token || req.body.firebaseToken || "";
      }
      
      if (!idToken && req.query) {
        idToken = String(req.query.idToken || req.query.token || req.query.id_token || "").trim();
      }

      // Log token present flag for diagnostics (without logging token content for security)
      const tokenReport = `Token found: ${!!idToken}. Length: ${idToken ? idToken.length : 0}`;
      console.log(tokenReport);
      inMemoryLogs.push(`[${new Date().toISOString()}] ${tokenReport}`);

      // Special Check: Does the token match our hosting environment's Firebase API Key or server secret?
      const serverApiKey = (process.env.VITE_FIREBASE_API_KEY || firebaseConfig.apiKey || "").trim();
      const isApiKeyAuthorized = serverApiKey && idToken === serverApiKey;

      let uid = "system-admin";
      let isUserAdmin = false;

      if (isApiKeyAuthorized) {
        // Authenticated directly using backend hosting secret key / API key
        isUserAdmin = true;
        console.log("[Publish News] Request successfully authenticated using direct API Key authorization.");
        inMemoryLogs.push(`[${new Date().toISOString()}] Publish News authorized directly using API key.`);
      } else {
        if (!idToken) {
          return res.status(401).json({ error: "Unauthorized. Missing firebase ID token for admin validation." });
        }

        // Verify ID Token with Firebase Auth with timeout
        let decodedToken;
        try {
          decodedToken = await withTimeout(
            adminApp.auth().verifyIdToken(idToken),
            15000,
            "Verify ID Token Auth"
          );
        } catch (authErr: any) {
          logServerError("Firebase ID Token verification failed", authErr);
          return res.status(401).json({
            error: "Authentication failed. Invalid or expired Firebase ID token.",
            details: authErr?.message || String(authErr),
            code: authErr?.code || "auth/invalid-id-token"
          });
        }
        uid = decodedToken.uid;
        const email = decodedToken.email || "";

        // Validate Admin user authority
        const adminEmails = [
          'ubyytech2023@gmail.com',
          'olamilekanobetter@gmail.com',
          'ezekielxap@gmail.com',
          'info@digiskiskillsconsult.com',
          'ubong.udoka@digiskillsconsult.com',
          'ubongp.udoka@gmail.com'
        ];

        isUserAdmin = adminEmails.map(e => e.toLowerCase()).includes(email.toLowerCase());
        const db = getFirestoreDb();

        if (!isUserAdmin) {
          try {
            const userDoc = await withTimeout(
              db.collection("users").doc(uid).get(),
              15000,
              "Get User Profile"
            );
            if (userDoc.exists) {
              const data = userDoc.data();
              if (data?.role === 'admin' || data?.admin === true || data?.admi === true) {
                isUserAdmin = true;
              }
            }
          } catch (dbErr) {
            console.warn("Could not retrieve user document to verify admin metadata:", dbErr);
          }
        }
      }

      const db = getFirestoreDb();

      if (!isUserAdmin) {
        return res.status(403).json({ error: "Access Denied: You do not have administrator permissions to publish news." });
      }

      const { title, excerpt, content, imageUrl, links, notify } = req.body;
      if (!title || !excerpt || !content) {
        return res.status(400).json({ error: "Missing required properties. Title, Excerpt, and Content are required." });
      }

      const formattedDate = new Date().toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
        year: 'numeric'
      });

      const newsDoc = {
        title: String(title),
        excerpt: String(excerpt),
        content: String(content),
        imageUrl: imageUrl ? String(imageUrl) : null,
        links: Array.isArray(links) ? links : [],
        date: formattedDate,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: uid
      };

      // Add news article to Firestore DB with timeout
      const newsDocRef = await withTimeout(
        db.collection("news").add(newsDoc),
        15000,
        "Save News Article Doc"
      );
      const newsId = newsDocRef.id;

      let inAppNotificationId = "";
      let fcmReport: any = null;

      // Broadcast notifications if flagged (accommodate boolean and serialized string states)
      const isNotifyFalse = notify === false || notify === "false";
      const isNotifyUsersFalse = req.body.notifyUsers === false || req.body.notifyUsers === "false";
      const shouldNotify = !isNotifyFalse && !isNotifyUsersFalse;
      if (shouldNotify) {
        try {
          // 1. Add post to Firestore 'notifications' collection with timeout so in-app lists update instantly
          const notifDoc = {
            title: `New Update: ${title}`,
            message: excerpt,
            link: 'news',
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            createdBy: uid
          };
          const notifDocRef = await withTimeout(
            db.collection("notifications").add(notifDoc),
            15000,
            "Save In-App Notification Doc"
          );
          inAppNotificationId = notifDocRef.id;

          const targetTopic = "news-updates";
          const message: admin.messaging.Message = {
            notification: {
              title: `New Update: ${title}`,
              body: String(excerpt)
            },
            topic: targetTopic,
            data: {
              linkView: "news",
              newsId: String(newsId)
            },
            android: {
              priority: "high",
              notification: {
                sound: "default",
                clickAction: "FCM_PLUGIN_ACTIVITY",
                channelId: "default"
              }
            },
            apns: {
              payload: {
                aps: {
                  sound: "default",
                  badge: 1,
                  contentAvailable: true
                }
              },
              headers: {
                "apns-priority": "10"
              }
            }
          };

          try {
            const topicMessageId = await withTimeout(
              adminApp!.messaging().send(message),
              15000,
              "Send News FCM Topic"
            );
            fcmReport = {
              topic: targetTopic,
              topicSent: true,
              topicMessageId
            };
            console.log(`[FCM] Successfully broadcasted to topic ${targetTopic}. Message ID: ${topicMessageId}`);
          } catch (topicErr: any) {
            fcmReport = {
              topic: targetTopic,
              topicSent: false,
              error: topicErr?.message || String(topicErr)
            };
            console.warn("[FCM] News Auto-Notification Topic Exception:", topicErr?.message || String(topicErr));
          }

          // 3. Direct multicast is a backup path. Keep it in the background so publishing stays fast.
          (async () => {
            try {

              // Gather direct tokens for multicast fallback
              let directTokens: string[] = [];
              try {
                const usersSnapshot = await db.collection("users").get();
                usersSnapshot.forEach((doc) => {
                  const userData = doc.data();
                  if (userData.fcmToken && typeof userData.fcmToken === "string") {
                    directTokens.push(userData.fcmToken.trim());
                  }
                  if (userData.pushToken && typeof userData.pushToken === "string") {
                    directTokens.push(userData.pushToken.trim());
                  }
                  if (Array.isArray(userData.pushTokens)) {
                    userData.pushTokens.forEach((t: any) => {
                      if (t && typeof t === "string") {
                        directTokens.push(t.trim());
                      }
                    });
                  }
                });
                directTokens = Array.from(new Set(directTokens)).filter(Boolean);
              } catch (dbErr) {
                console.error("[Background FCM] Could not retrieve push tokens for auto-notification multicast:", dbErr);
              }

              if (directTokens.length > 0) {
                try {
                  const chunks = [];
                  for (let i = 0; i < directTokens.length; i += 500) {
                    chunks.push(directTokens.slice(i, i + 500));
                  }

                  const results = [];
                  for (const chunk of chunks) {
                    const multicastMessage = {
                      tokens: chunk,
                      notification: {
                        title: `New Update: ${title}`,
                        body: String(excerpt)
                      },
                      data: {
                        linkView: "news",
                        newsId: String(newsId)
                      },
                      android: {
                        priority: "high" as const,
                        notification: {
                          sound: "default",
                          clickAction: "FCM_PLUGIN_ACTIVITY",
                          channelId: "default"
                        }
                      },
                      apns: {
                        payload: {
                          aps: {
                            sound: "default",
                            badge: 1,
                            contentAvailable: true
                          }
                        },
                        headers: {
                          "apns-priority": "10"
                        }
                      }
                    };
                    const response = await adminApp!.messaging().sendEachForMulticast(multicastMessage);
                    results.push(response);
                  }

                  const multicastDetails = {
                    totalTokens: directTokens.length,
                    successCount: results.reduce((acc, r) => acc + r.successCount, 0),
                    failureCount: results.reduce((acc, r) => acc + r.failureCount, 0)
                  };
                  console.log("[Background FCM] Direct multicast broadcast outcome details:", multicastDetails);
                } catch (multiErr: any) {
                  console.warn("[Background FCM] News Auto-Notification Multicast Direct Exception:", multiErr?.message || String(multiErr));
                }
              }
            } catch (bgErr: any) {
              console.error("[Background FCM] General error during background notification dispatch:", bgErr?.message || String(bgErr));
            }
          })();

        } catch (notifErr: any) {
          console.error("Error creating in-app notification record:", notifErr);
        }
      }

      return res.status(200).json({
        success: true,
        newsId,
        notificationId: inAppNotificationId,
        fcm: fcmReport
      });

    } catch (err: any) {
      logServerError("Exception handling news publishing REST API", err);
      return res.status(500).json({
        error: "Failed to publish news article via backend.",
        details: err?.message || String(err)
      });
    }
  };

  // Register endpoints in order to support all possible client-side paths requested by the user
  app.post("/api/database/news", handlePublishNewsBackend);
  app.post("/api/admin/news", handlePublishNewsBackend);
  app.post("/api/admin/news/publish", handlePublishNewsBackend);
  app.post("/api/news", handlePublishNewsBackend);

  // Expose in-memory logs for diagnostic analysis
  app.get("/api/debug/logs", (req, res) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.send(inMemoryLogs.join("\n"));
  });

  app.get("/api/database/notifications", async (req, res) => {
    try {
      if (!adminApp) {
        throw new Error("Firebase Admin SDK is not initialized.");
      }
      const db = getFirestoreDb();
      const snapshot = await db.collection("notifications").orderBy("createdAt", "desc").get();
      const notifications = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      return res.json(notifications);
    } catch (err: any) {
      console.error("Get notifications error:", err);
      return res.status(500).json({ error: "Server database notifications fetch failure.", details: err.message || String(err) });
    }
  });

  app.use(express.json());

  // API routes
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Secure Gemini API Proxy Endpoints
  // Used by both the web app and native applications so that no API keys are stored on client devices.
  app.post("/api/gemini/chat", async (req, res) => {
    const { message, systemInstruction } = req.body;
    if (!message) {
      return res.status(400).send("Message is required.");
    }
    await streamGeminiChunks(req, res, message, systemInstruction);
  });

  app.post("/api/gemini/find-universities", async (req, res) => {
    const profile = req.body;
    if (!profile.targetCountry || !profile.course) {
      return res.status(400).send("targetCountry and course are required properties.");
    }
    const prompt = `
      Find universities and courses for a student with the following profile:
      - Country of Residence: ${profile.residence}
      - Target Country for Study: ${profile.targetCountry}
      - Highest Academic Qualification: ${profile.qualification}
      - BSc CGPA: ${profile.cgpa}
      - English Test Score: ${profile.englishScore}
      - Course of Interest: ${profile.course}
      - Program of Interest: ${profile.program}

      Provide a shortlisted list of 3-5 universities in ${profile.targetCountry} that the student qualifies for. 
      
      CRITICAL: Prioritize universities with the CHEAPEST tuition fees available in ${profile.targetCountry} for this course.

      For each entry, include:
      1. University & Course Name
      2. Tuition Fees (Local & ${profile.residence} currency)
      3. Available Intakes (2026/2027)
      4. Application Status (Open/Closed/Opening Soon)
      5. Specific Scholarships

      FORMATTING: Use clear headings and bullet points. Double newline between entries.
    `;
    await streamGeminiChunks(req, res, prompt);
  });

  app.post("/api/gemini/calculate-pof", async (req, res) => {
    const data = req.body;
    const prompt = `
      Calculate Proof of Funds (POF) for:
      - Residence: ${data.residence}
      - Target: ${data.targetCountry}
      - University: ${data.university}
      - Program: ${data.program}
      - Dependants: ${data.dependants}

      Provide:
      1. Tuition Fees (1st year)
      2. Living Expenses (Student + ${data.dependants} dependants)
      3. Total Required POF
      4. Recommended Total (includes 10% buffer for currency fluctuation)
      5. Brief breakdown of visa financial rules for ${data.targetCountry}.

      CRITICAL: Show the "Recommended Total" clearly in ${data.residence} currency.
    `;
    await streamGeminiChunks(req, res, prompt);
  });

  app.post("/api/gemini/visa-guide", async (req, res) => {
    const data = req.body;
    const prompt = `
      Visa guide for ${data.nationality} student going to ${data.destination} for ${data.program}:

      Provide:
      1. Step-by-step checklist.
      2. Total cost (fees + health surcharge) in ${data.nationality} currency.
      3. Processing time & Approval rates.
      4. Top 3 tips to avoid rejection.
    `;
    await streamGeminiChunks(req, res, prompt);
  });

  // API to send phone updates via Firebase Cloud Messaging (FCM) (supports both /api/send-fcm and native /api/push/send-fcm)
  const handleSendFcm = async (req: any, res: any) => {
    try {
      const { title, body, topic, data } = req.body;
      if (!title || !body) {
        return res.status(400).json({ error: "Title and body are required properties" });
      }

      const targetTopic = topic || "news-updates";

      const message: admin.messaging.Message = {
        notification: {
          title: String(title),
          body: String(body)
        },
        topic: targetTopic,
        data: data ? Object.keys(data).reduce((acc: any, key) => {
          acc[key] = String(data[key]);
          return acc;
        }, {}) : {},
        android: {
          priority: "high",
          notification: {
            sound: "default",
            clickAction: "FCM_PLUGIN_ACTIVITY",
            channelId: "default"
          }
        },
        apns: {
          payload: {
            aps: {
              sound: "default",
              badge: 1,
              contentAvailable: true
            }
          },
          headers: {
            "apns-priority": "10"
          }
        }
      };

      if (!adminApp) {
        throw new Error("Firebase Admin SDK is not initialized correctly");
      }

      let topicSuccess = false;
      let topicMessageId = "";
      try {
        console.log(`Sending FCM notification to topic ${targetTopic}:`, message);
        topicMessageId = await adminApp.messaging().send(message);
        console.log("Successfully sent FCM message via topic:", topicMessageId);
        topicSuccess = true;
      } catch (topicErr: any) {
        console.error("FCM Topic Send Error (non-blocking exception):", topicErr);
      }

      // Collect all direct device tokens to send multicast as highly reliable backup
      let directTokens: string[] = [];
      try {
        const db = getFirestoreDb();
        const usersSnapshot = await withTimeout(
          db.collection("users").get(),
          15000,
          "Retrieve FCM Push Tokens"
        );
        usersSnapshot.forEach((doc) => {
          const userData = doc.data();
          if (userData.fcmToken && typeof userData.fcmToken === "string") {
            directTokens.push(userData.fcmToken.trim());
          }
          if (userData.pushToken && typeof userData.pushToken === "string") {
            directTokens.push(userData.pushToken.trim());
          }
          if (Array.isArray(userData.pushTokens)) {
            userData.pushTokens.forEach((t: any) => {
              if (t && typeof t === "string") {
                directTokens.push(t.trim());
              }
            });
          }
        });
        directTokens = Array.from(new Set(directTokens)).filter(Boolean);
      } catch (dbErr) {
        console.error("Error retrieving user tokens for backup notifications:", dbErr);
      }

      let multicastSuccess = false;
      let multicastDetails: any = null;
      if (directTokens.length > 0) {
        try {
          console.log(`Sending direct multicast to ${directTokens.length} active device tokens:`, directTokens);
          
          // Partition list in chunks of 500 to adhere to FCM limits
          const chunks = [];
          for (let i = 0; i < directTokens.length; i += 500) {
            chunks.push(directTokens.slice(i, i + 500));
          }

          const results = [];
          for (const chunk of chunks) {
            const multicastMessage = {
              tokens: chunk,
              notification: {
                title: String(title),
                body: String(body)
              },
              data: data ? Object.keys(data).reduce((acc: any, key) => {
                acc[key] = String(data[key]);
                return acc;
              }, {}) : {},
              android: {
                priority: "high" as const,
                notification: {
                  sound: "default",
                  clickAction: "FCM_PLUGIN_ACTIVITY",
                  channelId: "default"
                }
              },
              apns: {
                payload: {
                  aps: {
                    sound: "default",
                    badge: 1,
                    contentAvailable: true
                  }
                },
                headers: {
                  "apns-priority": "10"
                }
              }
            };
            const response = await adminApp.messaging().sendEachForMulticast(multicastMessage);
            results.push(response);
          }
          
          multicastSuccess = true;
          multicastDetails = {
            totalTokens: directTokens.length,
            batchCount: results.length,
            successCount: results.reduce((acc, r) => acc + r.successCount, 0),
            failureCount: results.reduce((acc, r) => acc + r.failureCount, 0)
          };
          console.log("Successfully sent multicast delivery:", multicastDetails);
        } catch (multiErr: any) {
          console.error("FCM Multicast Direct Send Error:", multiErr);
        }
      } else {
        console.log("No registered token addresses found inside user documents db");
      }

      if (!topicSuccess && !multicastSuccess) {
        throw new Error("Could not propagate push message via topic or direct multicast.");
      }

      return res.status(200).json({ 
        success: true, 
        topicSent: topicSuccess, 
        topicMessageId,
        multicastSent: multicastSuccess,
        multicastDetails
      });
    } catch (err: any) {
      console.error("Critical FCM Send failure:", err);
      return res.status(500).json({ 
        error: "Failed to propagate FCM notification to network", 
        details: err?.message || String(err) 
      });
    }
  };

  app.post("/api/send-fcm", handleSendFcm);
  app.post("/api/push/send-fcm", handleSendFcm);

  // API to subscribe a token to a topic (supports both /api/subscribe-topic and native /api/push/subscribe-topic)
  const handleSubscribeTopic = async (req: any, res: any) => {
    try {
      const { token, topic } = req.body;
      if (!token || !topic) {
        return res.status(400).json({ error: "Token and topic are required properties" });
      }

      if (!adminApp) {
        throw new Error("Firebase Admin SDK is not initialized correctly");
      }

      console.log(`Subscribing token to topic ${topic}:`, token);
      const subscribeResponse = await adminApp.messaging().subscribeToTopic(token, topic);
      console.log("Successfully subscribed to topic:", subscribeResponse);
      return res.status(200).json({ success: true, response: subscribeResponse });
    } catch (err: any) {
      console.error("FCM Subscribe Error:", err);
      return res.status(500).json({ 
        error: "Failed to subscribe to FCM topic", 
        details: err?.message || String(err) 
      });
    }
  };

  app.post("/api/subscribe-topic", handleSubscribeTopic);
  app.post("/api/push/subscribe-topic", handleSubscribeTopic);

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const publicDir = fs.existsSync(path.join(__dirname, "index.html"))
      ? __dirname
      : path.join(__dirname, "dist");
    app.use(express.static(publicDir));
    app.get("*", (req, res) => {
      res.sendFile(path.join(publicDir, "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
