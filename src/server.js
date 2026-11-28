import { createApp } from './app.js';
import { config } from './config.js';

const { server } = createApp(config);
server.listen(config.port, () => {
  console.log(`webhook service listening on :${config.port}, courier at ${config.courierBaseUrl}`);
});
