"use strict";

class SerialQueue {
  constructor(maxPending = 40) {
    if (!Number.isInteger(maxPending) || maxPending < 1) {
      throw new TypeError("maxPending must be a positive integer");
    }
    this.maxPending = maxPending;
    this.pending = [];
    this.running = false;
  }

  enqueue(task) {
    if (typeof task !== "function") return Promise.reject(new TypeError("Queue task must be a function"));
    if (this.pending.length >= this.maxPending) {
      return Promise.reject(new Error("Minecraft-Befehlswarteschlange ist ausgelastet. Bitte später erneut versuchen."));
    }
    return new Promise((resolve, reject) => {
      this.pending.push({ task, resolve, reject });
      void this.drain();
    });
  }

  clear(error = new Error("Warteschlange wurde geleert.")) {
    for (const job of this.pending.splice(0)) job.reject(error);
  }

  async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending.length) {
        const job = this.pending.shift();
        try {
          job.resolve(await job.task());
        } catch (error) {
          job.reject(error);
        }
      }
    } finally {
      this.running = false;
      if (this.pending.length) void this.drain();
    }
  }

  get size() {
    return this.pending.length;
  }
}

module.exports = { SerialQueue };
