const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require("@expo/config-plugins");
const fs = require("fs");
const path = require("path");

const PACKAGE_NAME = "com.multiplexrounds.fyerssmartai";
const SERVICE_CLASS = "VgrowLiveMonitorService";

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
    const alreadyAdded = application.service.some(
      (item) => item.$ && item.$["android:name"] === "." + SERVICE_CLASS
    );

    if (!alreadyAdded) {
      application.service.push({
        $: {
          "android:name": "." + SERVICE_CLASS,
          "android:enabled": "true",
          "android:exported": "false",
          "android:stopWithTask": "false",
          "android:foregroundServiceType": "specialUse",
        },
        property: [
          {
            $: {
              "android:name": "android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE",
              "android:value": "User-initiated ongoing market-data monitoring",
            },
          },
        ],
      });
    }
    return mod;
  });
}

function withVgrowMainApplication(config) {
  return withMainApplication(config, (mod) => {
    const source = mod.modResults.contents;
    if (source.includes("VgrowLiveMonitorService")) return mod;

    const startCode = [
      "    // Vgrow: start the independent Android foreground service.",
      "    val vgrowServiceIntent = android.content.Intent(this, " +
        PACKAGE_NAME + "." + SERVICE_CLASS + "::class.java)",
      "    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {",
      "      startForegroundService(vgrowServiceIntent)",
      "    } else {",
      "      startService(vgrowServiceIntent)",
      "    }",
    ].join("\n");

    if (!source.includes("super.onCreate()")) {
      throw new Error("Vgrow Foreground Service: MainApplication onCreate() hook not found; refusing unsafe modification.");
    }
    mod.modResults.contents = source.replace("super.onCreate()", "super.onCreate()\n" + startCode);
    return mod;
  });
}

function withVgrowServiceSource(config) {
  return withDangerousMod(config, [
    "android",
    async (mod) => {
      const javaDir = path.join(
        mod.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "java",
        ...PACKAGE_NAME.split(".")
      );
      fs.mkdirSync(javaDir, { recursive: true });
      const javaFile = path.join(javaDir, SERVICE_CLASS + ".java");
      const javaSource = String.raw\`package com.multiplexrounds.fyerssmartai;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

public class VgrowLiveMonitorService extends Service {
  private static final String CHANNEL_ID = "vgrow-background-service";
  private static final int NOTIFICATION_ID = 5401;

  @Override
  public void onCreate() {
    super.onCreate();
    createNotificationChannel();
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    Notification notification = buildNotification();
    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
      );
    } else {
      startForeground(NOTIFICATION_ID, notification);
    }
    return START_STICKY;
  }

  private void createNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      NotificationChannel channel = new NotificationChannel(
        CHANNEL_ID,
        "Vgrow Background Service",
        NotificationManager.IMPORTANCE_LOW
      );
      channel.setDescription("Keeps Vgrow's background process prioritized while the app is in use.");
      channel.setShowBadge(false);
      NotificationManager manager = getSystemService(NotificationManager.class);
      if (manager != null) manager.createNotificationChannel(channel);
    }
  }

  private Notification buildNotification() {
    Intent launchIntent = getPackageManager().getLaunchIntentForPackage(getPackageName());
    PendingIntent pendingIntent = launchIntent == null ? null : PendingIntent.getActivity(
      this,
      0,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT |
        (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0)
    );

    Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
      ? new Notification.Builder(this, CHANNEL_ID)
      : new Notification.Builder(this);

    builder
      .setSmallIcon(getApplicationInfo().icon)
      .setContentTitle("Vgrow Background Service Active")
      .setContentText("Background support is active. Live feed availability depends on Android and app state.")
      .setCategory(Notification.CATEGORY_SERVICE)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false);

    if (pendingIntent != null) builder.setContentIntent(pendingIntent);
    return builder.build();
  }

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }
}
\`;
      fs.writeFileSync(javaFile, javaSource, "utf8");
      return mod;
    },
  ]);
}

module.exports = function withVgrowForegroundService(config) {
  config = withVgrowManifest(config);
  config = withVgrowMainApplication(config);
  config = withVgrowServiceSource(config);
  return config;
};
