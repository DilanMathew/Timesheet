const { migrate } = require('./db');
const { createApp } = require('./app');

const port = Number(process.env.PORT || 3000);

migrate()
  .then(() => {
    createApp().listen(port, () => console.log(`Timesheet listening on port ${port}`));
  })
  .catch((err) => {
    console.error('Failed to start:', err);
    process.exit(1);
  });
