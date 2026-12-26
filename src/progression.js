const KEY = "ki_prog_v1";
const SP1_PENALTY_MS = 5 * 60 * 1000;

export class ProgressionManager {
  constructor() {
    this.state = this.load();
  }

  load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
      return {
        credits: Number.isFinite(raw.credits) ? raw.credits : 0, // awal 0; hanya naik saat menang
        lossesInRow: Number.isFinite(raw.lossesInRow) ? raw.lossesInRow : 0,
        sp1Until: Number.isFinite(raw.sp1Until) ? raw.sp1Until : 0
      };
    } catch {
      return { credits: 0, lossesInRow: 0, sp1Until: 0 };
    }
  }

  save() {
    localStorage.setItem(KEY, JSON.stringify(this.state));
  }

  getSp1RemainingMs(now = Date.now()) {
    return Math.max(0, this.state.sp1Until - now);
  }

  onWinLevel(rewardCredits = 1) {
    this.state.credits += rewardCredits;
    this.state.lossesInRow = 0;
    this.save();
  }

  onLoseLevel(levelIdx) {
    // Aturan 10: kalah di level 1 kembali ke awal tanpa mengurangi credit
    if (levelIdx === 0) {
      this.state.credits = 0;
    }
    this.state.lossesInRow += 1;
    if (this.state.lossesInRow >= 3) {
      this.state.sp1Until = Date.now() + SP1_PENALTY_MS;
      this.state.lossesInRow = 0;
    }
    this.save();
  }

  canContinue() {
    return this.state.credits > 0 && this.getSp1RemainingMs() === 0;
  }

  consumeContinueCredit() {
    if (!this.canContinue()) return false;
    this.state.credits -= 1;
    this.save();
    return true;
  }
}