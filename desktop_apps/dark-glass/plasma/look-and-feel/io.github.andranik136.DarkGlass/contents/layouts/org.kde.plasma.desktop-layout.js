var desktopsArray = desktopsForActivity(currentActivity());
for (var j = 0; j < desktopsArray.length; j++) {
    desktopsArray[j].wallpaperPlugin = "org.kde.image";
    desktopsArray[j].currentConfigGroup = ["Wallpaper", "org.kde.image", "General"];
    desktopsArray[j].writeConfig("Image", "DarkGlass");
}

var panel = new Panel;
var panelScreen = panel.screen;
panel.location = "bottom";
panel.floating = true;
panel.alignment = "center";
panel.hiding = "none";
panel.height = 2 * Math.ceil(gridUnit * 2.5 / 2);

var geo = screenGeometry(panelScreen);
if (geo && geo.width > 0) {
    panel.minimumLength = Math.min(geo.width - 120, 960);
    panel.maximumLength = Math.min(geo.width - 48, 1280);
}

var kickoff = panel.addWidget("org.kde.plasma.kickoff");
kickoff.currentConfigGroup = ["General"];
kickoff.writeConfig("icon", "bazzite-logo-icon");

var tasks = panel.addWidget("org.kde.plasma.taskmanager");
tasks.currentConfigGroup = ["General"];
tasks.writeConfig("launchers", [
    "applications:steam.desktop",
    "preferred://filemanager",
    "preferred://browser",
    "applications:org.kde.konsole.desktop"
]);

panel.addWidget("org.kde.plasma.marginsseparator");
panel.addWidget("org.kde.plasma.systemtray");
panel.addWidget("org.kde.plasma.digitalclock");
