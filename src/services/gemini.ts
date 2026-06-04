// Secure Client-Side Gemini Service Proxy
// This file communicates with our Express backend endpoints which securely execute the Gemini SDK.
// This prevents exposing any Google Gemini API keys in the client-side browser bundle.

import { getApiUrl } from "../lib/api";

async function* streamFromServer(path: string, payload: any): AsyncIterable<string> {
  try {
    const resolvedUrl = getApiUrl(path);
    const response = await fetch(resolvedUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(errorText || `Server responded with status code ${response.status}`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error("Response body is not readable.");
    }

    const decoder = new TextDecoder("utf-8");
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunkText = decoder.decode(value, { stream: true });
      yield chunkText;
    }
  } catch (err: any) {
    console.error(`Error streaming from ${path}:`, err);
    throw err;
  }
}

export const chatWithGeminiStream = (message: string, systemInstruction?: string) => {
  return streamFromServer("/api/gemini/chat", { message, systemInstruction });
};

export const findUniversitiesStream = (profile: any) => {
  return streamFromServer("/api/gemini/find-universities", profile);
};

export const calculatePOFStream = (data: any) => {
  return streamFromServer("/api/gemini/calculate-pof", data);
};

export const getVisaGuideStream = (data: any) => {
  return streamFromServer("/api/gemini/visa-guide", data);
};
