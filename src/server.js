const { migrate } = require('./db');
const { createApp } = require('./app');

const port = Number(process.env.PORT || 3000);

async function start() {
  await migrate();
  if (process.env.DEMO_MODE === '1') {
    const demo = require('./seed-demo');
    await demo.seedDemo();
    await demo.prepareDemoAccess();
  }
  createApp().listen(port, () => console.log(`Timesheet listening on port ${port}`));
}

start().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
