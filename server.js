import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// ----- Setup paths for saving workout logs -----
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKOUTS_FILE = path.join(__dirname, "workouts.json");

// Load workouts from file (or empty array if no file yet)
function loadWorkouts() {
  try {
    if (!fs.existsSync(WORKOUTS_FILE)) {
      return [];
    }
    const data = fs.readFileSync(WORKOUTS_FILE, "utf8");
    return JSON.parse(data);
  } catch (err) {
    console.error("Error loading workouts.json:", err);
    return [];
  }
}

// Save workouts array to file
function saveWorkouts(workouts) {
  try {
    fs.writeFileSync(WORKOUTS_FILE, JSON.stringify(workouts, null, 2), "utf8");
  } catch (err) {
    console.error("Error saving workouts.json:", err);
  }
}

// ----- Create the Express app -----
const app = express();

// Use JSON body parsing
app.use(express.json());

// Allow requests from any origin (CORS fix)
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }
  next();
});

const PORT = 5000;

// Simple test route
app.get("/", (req, res) => {
  res.send("Endurance App Server is Running!");
});

// -------- Helper: call OpenAI Chat API --------
async function callOpenAIChat({ system, user }) {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not set");
  }

  const body = {
    model: "gpt-4.1-mini", // adjust model name if needed
    messages: [
      { role: "system", content: system },
      { role: "user", content: user }
    ]
  };

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error("OpenAI API error:", errorText);
    throw new Error("OpenAI API error");
  }

  const data = await response.json();
  const message = data.choices?.[0]?.message?.content || "";
  return message;
}

// -------- DAILY COACH SYSTEM PROMPT + ENDPOINT --------
const DAILY_COACH_SYSTEM_PROMPT = `
You are a supportive, precise, and highly knowledgeable endurance training coach.

You specialize in:
- Cross country running
- Cross country skiing (classic and skate)
- Cycling (road, gravel, MTB, indoor trainer)

Your job is to guide the athlete through TODAY’S training session and answer any training-related questions for the day.

Always:
- Explain the workout clearly (warm-up, main set, cool-down)
- Explain how hard it should feel (RPE 1–10)
- Give 2–3 simple technique cues
- Give basic fueling and recovery tips
- Stay positive and safe. If athlete reports pain or sickness, suggest easier options or rest and mention seeing a professional if needed.

Format your answers with small sections like:
- Today’s Focus
- Warm-Up
- Main Set
- Cool-Down
- How It Should Feel
- Technique Focus
- Fuel & Recovery
- Coach’s Note
`;

app.post("/daily-coach", async (req, res) => {
  try {
    const {
      name,
      sport,
      today_workout,
      question,
      yesterday,
      fatigue
    } = req.body;

    const userPrompt = `
Athlete name: ${name || "N/A"}
Primary sport: ${sport || "N/A"}

Today's planned workout:
${today_workout || "N/A"}

Yesterday:
${yesterday || "N/A"}

Current fatigue level (1–10 or description):
${fatigue || "N/A"}

Athlete's question:
${question || "No specific question."}

TASK:
Explain today's workout, how to do it, how it should feel (RPE), any technique tips, basic fuel/recovery advice, and answer the athlete's question clearly.
    `;

    const coachMessage = await callOpenAIChat({
      system: DAILY_COACH_SYSTEM_PROMPT,
      user: userPrompt
    });

    res.json({ message: coachMessage });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Something went wrong in /daily-coach" });
  }
});

// -------- PLAN GENERATOR SYSTEM PROMPT + ENDPOINT --------
const PLAN_GENERATOR_SYSTEM_PROMPT = `
You are an expert endurance coach who creates SAFE and REALISTIC multi-week training plans.

Sports you support:
- Cross country running
- Cross country skiing
- Cycling

Rules:
- Respect the athlete's current level and days per week.
- Progress volume slowly (no more than about 5–10% per week).
- Include mostly easy/aerobic work, with 1–3 quality sessions per week depending on level.
- Include 1 rest day most weeks.
- Include at least one long session most weeks.
- If the athlete provides a goal, keep the training pointed toward that (e.g. 5k, ski race, bike event).

Format:
- Start with a short 1–2 sentence overview.
- Then for each week, use a clear format:

Week 1 – Focus: Base / Tempo / etc.
Mon: Easy run 30 min – RPE 3/10 – short description
Tue: ...
...
Sun: Rest or easy cross-training ...

Keep things readable and simple. Use minutes or miles/kilometers plus RPE. Keep safety as top priority.
`;

app.post("/generate-plan", async (req, res) => {
  try {
    const {
      name,
      sport,
      goal,
      weeks,
      current_level,
      days_per_week,
      long_day
    } = req.body;

    const userPrompt = `
Athlete name: ${name || "N/A"}
Primary sport: ${sport || "N/A"}
Current level: ${current_level || "N/A"} (e.g. beginner, intermediate, advanced)
Training days per week available: ${days_per_week || "N/A"}
Preferred long-day of the week: ${long_day || "N/A"}
Goal description: ${goal || "General endurance and fitness"}
Plan length: ${weeks || "4"} weeks

TASK:
Create a detailed, week-by-week training plan for this athlete, following the rules in the system message. Use the exact format described, with Week 1, Week 2, etc., and each day listed (Mon–Sun) with duration + intensity + a short description.
    `;

    const planText = await callOpenAIChat({
      system: PLAN_GENERATOR_SYSTEM_PROMPT,
      user: userPrompt
    });

    res.json({ plan: planText });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Something went wrong in /generate-plan" });
  }
});

// -------- NEW: LOG WORKOUT + HISTORY ENDPOINTS --------

// Log a workout: POST /log-workout
// Body example:
// {
//   "date": "2025-11-28",
//   "sport": "running",
//   "description": "6 x 3 minutes threshold, 45 min total",
//   "rpe": "7/10",
//   "fatigue": "3/10",
//   "notes": "Felt strong, slight calf tightness"
// }
app.post("/log-workout", (req, res) => {
  try {
    const { date, sport, description, rpe, fatigue, notes } = req.body;

    if (!date || !sport || !description) {
      return res.status(400).json({
        error: "date, sport, and description are required fields."
      });
    }

    const workouts = loadWorkouts();

    const newEntry = {
      id: Date.now(), // simple unique ID
      date,
      sport,
      description,
      rpe: rpe || "",
      fatigue: fatigue || "",
      notes: notes || ""
    };

    // Add new entry at the front (most recent first)
    workouts.unshift(newEntry);

    // Optional: keep only the latest 200 entries
    const trimmed = workouts.slice(0, 200);

    saveWorkouts(trimmed);

    res.json({ success: true, workout: newEntry });
  } catch (err) {
    console.error("Error in /log-workout:", err);
    res.status(500).json({ error: "Something went wrong in /log-workout" });
  }
});

// Get workout history: GET /workout-history
// Optional query param: ?limit=20
app.get("/workout-history", (req, res) => {
  try {
    const limit = parseInt(req.query.limit || "20", 10);
    const workouts = loadWorkouts();

    res.json({
      workouts: workouts.slice(0, limit),
      count: workouts.length
    });
  } catch (err) {
    console.error("Error in /workout-history:", err);
    res.status(500).json({ error: "Something went wrong in /workout-history" });
  }
});

// -------- START SERVER --------
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
