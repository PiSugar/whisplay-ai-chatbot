For live battery level and connectivity, send parent.postMessage({type:"whisplay_app_status"}, "*")
and listen for a message from parent of type "whisplay_app_status" with batteryLevel (percent or null),
battery and networkConnected (boolean). The PiSugar battery object is {model, level, charging}, or null
if absent. Level is a percent and charging is a boolean; either may be null when unknown.
For board, platform, kernel, architecture, CPU and memory data, send type
"whisplay_app_system" to parent and listen for the same type with a system object.
Use system.cpuCount, system.cpuModel (string or null) and system.uptimeSeconds.
CPU utilization is system.cpuPercent (0–100) and system.cpuCorePercents (one percentage
per logical CPU). Insufficient samples may yield null; show unavailable and request another
snapshot about once per second. system.loadavg contains the 1-, 5- and 15-minute system load
averages. Never convert load averages into CPU utilization or per-core percentages.
Memory is system.memory = {total, free, available, used}, each in bytes.
The same live battery object is available at system.battery, including in backend.js.
For separate backend logic, include backend.js in files, without importing it in index.html.
Define globalThis.appBackend = { onStart(system), handleRequest(method, params, system), onStop(system) }.
Only handleRequest is required. All handlers are synchronous and can keep state in backend.js while the app is open.
Send parent.postMessage({type:"whisplay_app_backend", requestId:"1", method:"stats", params:{}}, "*").
Listen for that type from parent with matching requestId and result or error. The backend gets a current system
snapshot on every call. It cannot access Node modules, files, timers, or the network.
Use the HAT+ peripherals through parent.postMessage({type:"whisplay_app_hardware", action}, "*").
Send action "info" and listen for message type "whisplay_app_hardware", event "ready", with boolean capabilities
led, button, gyroscope, magnetometer and speaker. To set the RGB LED, send action "led" with color "#RRGGBB".
With speaker available, send action "tone" with integer frequency (60–3000 Hz), durationMs
(60–500), and optionally endFrequency in the same range for a sweep. The host plays one tone at
a time and sends event "tone_finished" with boolean played after an accepted tone.
Listen for event "button" with boolean pressed when handling the physical HAT+ button.
Send "start_sensors" for event "sensors" with gyroscope (deg/s) and magnetometer (raw counts), each a
{x,y,z} vector or null. Send "stop_sensors" when done. Sensor axes follow the unrotated HAT+ screen
(X right, Y up, Z out). The app has exclusive access to these chatbot controls while open.
Check capabilities and continue on touch-only hardware when a peripheral is unavailable.
