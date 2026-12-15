#!/usr/bin/env node
const requirements = [
  { area:"VK OAuth",variables:["VK_CLIENT_ID","VK_CLIENT_SECRET","VK_REDIRECT_URI"],url:"VK_REDIRECT_URI" },
  { area:"Yandex OAuth",variables:["YANDEX_CLIENT_ID","YANDEX_CLIENT_SECRET","YANDEX_REDIRECT_URI"],url:"YANDEX_REDIRECT_URI" },
  { area:"Media",variables:["MEDIA_BASE_URL","MEDIA_API_PASSWORD","MEDIA_CREDENTIAL_SECRET","MEDIA_CALLBACK_SECRET"],url:"MEDIA_BASE_URL" },
  { area:"Transcriber",variables:["TRANSCRIBER_BASE_URL","TRANSCRIPTION_CALLBACK_SECRET"],url:"TRANSCRIBER_BASE_URL" },
  { area:"Notifications",variables:["NOTIFICATIONS_BASE_URL","NOTIFICATIONS_SERVICE_TOKEN"],url:"NOTIFICATIONS_BASE_URL" },
  { area:"SMTP",variables:["SMTP_HOST","SMTP_PORT"],url:null },
  { area:"Production-like web",variables:["PUBLIC_WEB_BASE_URL","FRONTEND_OAUTH_CALLBACK_URL"],url:"PUBLIC_WEB_BASE_URL" },
];

const placeholder = (value) => !value || /^(change[_-]?me|example|todo|replace|localhost)/i.test(value)
  || value.includes(".example") || value.includes("localhost");

async function probe(url) {
  try {
    const target = new URL(url);
    const response = await fetch(target,{method:"GET",redirect:"manual",signal:AbortSignal.timeout(5000)});
    return { reachable:true,status:response.status };
  } catch (error) {
    return { reachable:false,error:error.name };
  }
}

const network = process.argv.includes("--network");
const checks=[];
for (const requirement of requirements) {
  const missing=requirement.variables.filter((name)=>placeholder(process.env[name]));
  const check={area:requirement.area,ready:missing.length===0,missingOrPlaceholder:missing};
  if (network && check.ready && requirement.url) check.probe=await probe(process.env[requirement.url]);
  checks.push(check);
}
const report={status:checks.every((check)=>check.ready&&(!check.probe||check.probe.reachable))?"ready":"blocked",checks};
process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
if (report.status!=="ready") process.exitCode=2;
