if (process.env.NODE_V8_COVERAGE) { for (const s of ["SIGINT","SIGTERM"]) process.on(s, () => { require("v8").takeCoverage(); process.exit(0); }); }
