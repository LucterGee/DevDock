const crypto = require('node:crypto');

const emptyState = () => ({ version: 1, repositories: [], identities: [], reports: [] });

// 老记录没有 title/meta，读取时按日期区间补标题，不需要迁移脚本
const normalizeReport = (input = {}) => {
  const startDate = String(input.startDate || '');
  const endDate = String(input.endDate || '');
  return {
    id: String(input.id || crypto.randomUUID()),
    createdAt: String(input.createdAt || new Date().toISOString()),
    startDate,
    endDate,
    title: String(input.title || '').trim() || [startDate, endDate].filter(Boolean).join(' ~ '),
    markdown: String(input.markdown || ''),
    meta: {
      authorNames: Array.isArray(input.meta?.authorNames) ? input.meta.authorNames.map(String) : [],
      commitCount: Number(input.meta?.commitCount) || 0,
      repositories: Array.isArray(input.meta?.repositories) ? input.meta.repositories.map(String) : []
    }
  };
};

const normalizeState = (value) => ({
  version: 1,
  repositories: Array.isArray(value?.repositories) ? value.repositories : [],
  identities: Array.isArray(value?.identities) ? value.identities : [],
  reports: Array.isArray(value?.reports) ? value.reports.map(normalizeReport) : []
});

// 列表只下发元数据，正文走 getReport，避免每次进页面把全部 Markdown 传一遍
const toSummary = ({ markdown, ...rest }) => rest;

const createReportStore = ({ read, write, maxReports = 50 }) => {
  const load = async () => normalizeState((await read()) || emptyState());
  const persist = async (state) => write(normalizeState(state));
  return {
    async loadConfig() {
      const state = await load();
      return { repositories: state.repositories, identities: state.identities };
    },
    async saveConfig(config = {}) {
      const state = await load();
      state.repositories = Array.isArray(config.repositories) ? config.repositories : state.repositories;
      state.identities = Array.isArray(config.identities) ? config.identities : state.identities;
      await persist(state);
      return { repositories: state.repositories, identities: state.identities };
    },
    async saveReport(report = {}) {
      const state = await load();
      // 覆盖同一条时保留原始创建时间，避免编辑旧汇报把它顶到列表最前
      const existing = state.reports.find((item) => item.id === String(report.id || ''));
      const saved = normalizeReport({ ...report, createdAt: report.createdAt || existing?.createdAt });
      state.reports = [saved, ...state.reports.filter((item) => item.id !== saved.id)]
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, maxReports);
      await persist(state);
      return saved;
    },
    async listReports() {
      return (await load()).reports.map(toSummary);
    },
    async getReport(id) {
      return (await load()).reports.find((report) => report.id === String(id || '')) || null;
    },
    async removeReport(id) {
      const state = await load();
      const target = String(id || '');
      const remaining = state.reports.filter((item) => item.id !== target);
      if (remaining.length === state.reports.length) return false;
      state.reports = remaining;
      await persist(state);
      return true;
    }
  };
};

module.exports = { createReportStore, emptyState, normalizeState, normalizeReport };
