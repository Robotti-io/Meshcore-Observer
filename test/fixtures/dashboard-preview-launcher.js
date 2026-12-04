import { parseDashboardPreviewArguments, startDashboardPreview } from './dashboard-preview.js';

let preview;
const stop = async () => {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
  try { await preview?.stop(); }
  catch {
    console.error('Could not stop the synthetic dashboard preview cleanly');
    process.exitCode = 1;
  }
};

try {
  const options = parseDashboardPreviewArguments(process.argv.slice(2));
  preview = await startDashboardPreview(options);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log(`Synthetic dashboard preview (${preview.scenario}): ${preview.baseUrl}`);
  console.log('Synthetic in-memory data only; no radio, MQTT or real database is connected. Ctrl+C stops the preview.');
  console.log('Charts retain the existing CDN requirement; this preview does not certify offline charts or RF behavior.');
} catch (error) {
  console.error(error.message);
  await stop();
  process.exitCode = 1;
}
