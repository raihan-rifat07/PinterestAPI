"use strict";

const jobs = new Map();
const JOB_TTL_MS = 30 * 60 * 1000;

function createJob() {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  jobs.set(id, { id, status: "pending", createdAt: Date.now(), result: null, error: null });
  return id;
}

function updateJob(id, patch) {
  const job = jobs.get(id);
  if (job) Object.assign(job, patch);
  return job;
}

function getJob(id) {
  const job = jobs.get(id);
  if (!job) return null;
  if (Date.now() - job.createdAt > JOB_TTL_MS) {
    jobs.delete(id);
    return null;
  }
  return job;
}

async function fireWebhook(url, payload) {
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    return true;
  } catch (err) {
    console.warn("[webhook] delivery failed:", err.message);
    return false;
  }
}

function sweepJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS) jobs.delete(id);
  }
}
setInterval(sweepJobs, 5 * 60_000).unref?.();

module.exports = { createJob, updateJob, getJob, fireWebhook };
