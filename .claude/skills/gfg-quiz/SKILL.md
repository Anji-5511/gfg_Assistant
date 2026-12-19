---
name: gfg-quiz
description: Help with the GeeksforGeeks PRACTICE quiz open in the user's debug Chrome. Default: analyse every question and report recommended answers (read-only). With "watch": start hands-free mode that selects the recommended option as the user scrolls (never submits). Learning use only.
---

# GFG practice-quiz helper (project: D:\Anji\ai_buddy)

For learning on GFG **practice** quizzes only. Do not use for live exams, proctored
tests or graded assessments; if the user says it is one, stop and say so.

## Hard rules
- NEVER click Submit, and never run `quiz_all.py` or `assistant.py` in a way that
  answers their prompts for the user. Submitting is done by the user (on the page,
  or typing SUBMIT / SUBMIT ALL in their own terminal).
- Selecting options happens ONLY in watch mode, and ONLY when the user typed
  `/gfg-quiz watch` (or clearly asked for hands-free mode) in this request.
- Never print, store or ask for API keys. The key lives in the user's Windows
  environment; pass it through the environment only, never echo it.

## Steps (both modes)
1. Check Chrome's debug port is up:
   `curl -s http://127.0.0.1:9222/json/version`
   If it fails, tell the user to double-click `start.bat` (it opens Chrome with the
   port), open the quiz in that window, and retry.
2. Load the saved key into the command's environment without printing it
   (PowerShell):
   `$env:GEMINI_API_KEY=[Environment]::GetEnvironmentVariable('GEMINI_API_KEY','User')`
   If it is empty, the scripts fall back to slow local Qwen; tell the user.

## Default mode: analyse (read-only)
Run: `D:\Anji\ai_buddy\venv\Scripts\python.exe D:\Anji\ai_buddy\quiz_all.py --analyse-only`
(can take several minutes; run in background). Then show the summary table in chat and
point out low-confidence answers, answers from local Qwen (less reliable) and skipped
typed-number questions.

## watch mode: hands-free selecting
Run in the background: `D:\Anji\ai_buddy\venv\Scripts\python.exe D:\Anji\ai_buddy\watch.py`
Tell the user: scroll to each question and wait; don't scroll while the AI is thinking;
it selects but NEVER submits; ask me to stop it when done (stop the background task).
Warn that the AI can be wrong and they should read each answer.

## Files
- quiz_reader.py reads questions (read-only); ask_ai.py / ask_qwen.py are the AI calls
- assistant.py: one question with confirmations; quiz_all.py: whole quiz; watch.py: hands-free
- start.bat: the user's double-click launcher; setup.bat: first-time setup on a new PC
