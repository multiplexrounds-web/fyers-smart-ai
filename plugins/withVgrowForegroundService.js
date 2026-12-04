const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require("@expo/config-plugins");
const fs = require("fs");
const path = require("path");

const PACKAGE_NAME = "com.multiplexrounds.fyerssmartai";
const SERVICE_CLASS = "VgrowLiveMonitorService";
const JAVA_SOURCE = "package com.multiplexrounds.fyerssmartai;\n\nimport android.app.Notification;\nimport android.app.NotificationChannel;\nimport android.app.NotificationManager;\nimport android.app.PendingIntent;\nimport android.app.Service;\nimport android.content.Intent;\nimport android.content.pm.ServiceInfo;\nimport android.os.Build;\nimport android.os.IBinder;\n\npublic class VgrowLiveMonitorService extends Service {\n  private static final String CHANNEL_ID = \"vgrow-background-service\";\n  private static final int NOTIFICATION_ID = 5401;\n  @Override public void onCreate() { super.onCreate(); createNotificationChannel(); }\n  @Override public int onStartCommand(Intent intent, int flags, int startId) {\n    Notification notification = buildNotification();\n    if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);\n    else startForeground(NOTIFICATION_ID, notification);\n    return START_STICKY;\n  }\n  private void createNotificationChannel() {\n    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {\n      NotificationChannel channel = new NotificationChannel(CHANNEL_ID, \"Vgrow Background Service\", NotificationManager.IMPORTANCE_LOW);\n      channel.setDescription(\"Keeps Vgrow's background process prioritized while the app is in use.\");\n      channel.setShowBadge(false);\n      NotificationManager manager = getSystemService(NotificationManager.class);\n      if (manager != null) manager.createNotificationChannel(channel);\n    }\n  }\n  private Notification buildNotification() {\n    Intent launchIntent = getPackageManager().getLaunchIntentForPackage(getPackageName());\n    PendingIntent pendingIntent = launchIntent == null ? null : PendingIntent.getActivity(this, 0, launchIntent, PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));\n    Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? new Notification.Builder(this, CHANNEL_ID) : new Notification.Builder(this);\n    builder.setSmallIcon(getApplicationInfo().icon)\n      .setContentTitle(\"Vgrow Background Service Active\")\n      .setContentText(\"Background support is active. Live feed availability depends on Android and app state.\")\n      .setCategory(Notification.CATEGORY_SERVICE).setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false);\n    if (pendingIntent != null) builder.setContentIntent(pendingIntent);\n    return builder.build();\n  }\n  @Override public IBinder onBind(Intent intent) { return null; }\n}\n";

function addPermission(manifest, permission) {
  const permissions = manifest.manifest["uses-permission"] || [];
  if (!permissions.some((item) => item.$ && item.$["android:name"] === permission)) {
    permissions.push({ $: { "android:name": permission } });
  }
  manifest.manifest["uses-permission"] = permissions;
}

function withVgrowManifest(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults;
    addPermission(manifest, "android.permission.FOREGROUND_SERVICE");
    addPermission(manifest, "android.permission.FOREGROUND_SERVICE_SPECIAL_USE");
    addPermission(manifest, "android.permission.POST_NOTIFICATIONS");
    const application = manifest.manifest.application[0];
    application.service = application.service || [];
    const exists = application.service.some((item) => item.$ && item.$["android:name"] === "." + SERVICE_CLASS);
    if (!exists) {
      application.service.push({
        $: {
          "android:name": "." + SERVICE_CLASS,
          "android:enabled": "true",
          "android:exported": "false",
          "android:stopWithTask": "false",
          "android:foregroundServiceType": "specialUse"
        },
        property: [{
          $: {
            "android:name": "android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE",
            "android:value": "User-initiated ongoing market-data monitoring"
          }
        }]
      });
    }
    return mod;
  });
}

function withVgrowMainApplication(config) {
  return withMainApplication(config, (mod) => {
    const source = mod.modResults.contents;
    if (source.includes("VgrowLiveMonitorService")) return mod;
    if (!source.includes("super.onCreate()")) {
      throw new Error("Vgrow Foreground Service: MainApplication onCreate() hook not found; refusing unsafe modification.");
    }
    const startCode = [
      "    // Vgrow: start the independent Android foreground service.",
      "    val vgrowServiceIntent = android.content.Intent(this, " + PACKAGE_NAME + "." + SERVICE_CLASS + "::class.java)",
      "    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {",
      "      startForegroundService(vgrowServiceIntent)",
      "    } else {",
      "      startService(vgrowServiceIntent)",
      "    }"
    ].join("\n");
    mod.modResults.contents = source.replace("super.onCreate()", "super.onCreate()\n" + startCode);
    return mod;
  });
}

function withVgrowServiceSource(config) {
  return withDangerousMod(config, ["android", async (mod) => {
    const javaDir = path.join(mod.modRequest.platformProjectRoot, "app", "src", "main", "java", ...PACKAGE_NAME.split("."));
    fs.mkdirSync(javaDir, { recursive: true });
    fs.writeFileSync(path.join(javaDir, SERVICE_CLASS + ".java"), JAVA_SOURCE, "utf8");
    return mod;
  }]);
}

module.exports = function withVgrowForegroundService(config) {
  config = withVgrowManifest(config);
  config = withVgrowMainApplication(config);
  config = withVgrowServiceSource(config);
  return config;
};
