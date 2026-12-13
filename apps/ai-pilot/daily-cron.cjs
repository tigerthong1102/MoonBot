// Recovery commands can run before dependencies are installed. The desktop bundler resolves this literal require.
module.exports = (...args) => require("../../shared/routine-schedule.ts").nextCronRuns(...args);
