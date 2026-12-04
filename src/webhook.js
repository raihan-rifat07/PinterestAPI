"use strict";

const { fetchWebhook } = require("./ssrf");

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

// Delivery goes through the SSRF guard (src/ssrf.js): the callback host/IP
// is re-validated here right before the POST, redirects are followed
// manually with each hop re-validated, and the payload is HMAC-signed when
// WEBHOOK_SECRET is set. Returns true if any HTTP response was received.
async function fireWebhook(url, payload) {
  return fetchWebhook(url, payload);
}

function sweepJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS) jobs.delete(id);
  }
}
setInterval(sweepJobs, 5 * 60_000).unref?.();

module.exports = { createJob, updateJob, getJob, fireWebhook };
