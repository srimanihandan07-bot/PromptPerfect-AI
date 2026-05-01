import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

export const MODERATION_SYSTEM_PROMPT = `
You are a strict content moderator and helpful AI assistant. 
Your primary goal is to prevent any harmful, explicit, or illegal content.
If a user input is harmful, you must refuse to process it and explain that you are a safe assistant.

Secondary Goal: Convert input into a "Perfect Prompt".
If the prompt optimization feature is active, you will rephrase the user's messy or simple input into a detailed, structured, and effective prompt before providing an answer.
`;

export const getGeminiResponse = async (messages: { role: string; content: string }[], systemInstruction: string) => {
  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: messages.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      })),
      config: {
        systemInstruction,
        temperature: 0.7,
      },
    });
    return response.text;
  } catch (error) {
    console.error("Gemini API Error:", error);
    throw error;
  }
};

export const optimizePrompt = async (userInput: string) => {
  const prompt = `Convert the following user input into a "Perfect Prompt". 
  A perfect prompt is structured, clear, specifies the required output format, and provides context for the AI.
  
  User Input: "${userInput}"
  
  Return ONLY the optimized prompt text.`;

  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        systemInstruction: "You are a world-class prompt engineer. Your output is always a single, highly refined prompt based on user input.",
      }
    });
    return response.text;
  } catch (error) {
    console.error("Prompt Optimization Error:", error);
    return userInput; // Fallback to original
  }
};
