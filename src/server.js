const { createApp } = require('./app');
const { migrate } = require('./db');

const port = Number(process.env.PORT || 3000);

migrate()
  .then(() => createApp().listen(port, () => console.log(`WorkDesk listening on :${port}`)))
  .catch((err) => {
    console.error('Startup failed:', err);
    process.exit(1);
  });
