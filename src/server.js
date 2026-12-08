const { migrate } = require('./db');
const { createApp } = require('./app');

const port = Number(process.env.PORT || 3000);

async function start() {
  await migrate();
  if (process.env.SEED_DEMO === '1') {
    await require('./seed-demo').seedDemo({ password: process.env.DEMO_PASSWORD });
  }
  createApp().listen(port, () => console.log(`Timesheet listening on port ${port}`));
}

start().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
