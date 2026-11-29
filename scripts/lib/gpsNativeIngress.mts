import { repairSource } from './gpsNativeRepair.mts';
export const locationRoot = 'expo-location/android/src/main/java/expo/modules/location/';
export const nativePath = locationRoot + 'TmsGpsIngress.kt';
export const ingressEdits = [
  { path: 'expo-location/android/src/main/AndroidManifest.xml', edits: [[
    '  <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
    '  <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />\n  <uses-permission android:name="android.permission.WAKE_LOCK" />'
  ]] },
  { path: locationRoot + 'LocationModule.kt', edits: [[`    Name("ExpoLocation")`, `    Name("ExpoLocation")
    AsyncFunction("tmsGpsConfigureAsync") { value: String -> TmsGpsIngress.configure(mContext, value) }
    AsyncFunction("tmsGpsQuarantineAsync") { value: String -> check(TmsGpsIngress.quarantine(mContext, value)) { "GPS quarantine could not be saved" } }
    AsyncFunction("tmsGpsAcknowledgeAsync") { id: String, owner: String -> TmsGpsIngress.acknowledge(mContext, id, owner) }`]] },
  { path: locationRoot + 'services/LocationTaskService.kt', edits: [
    ['  private var mKillService = false', '  private var mKillService = false\n  private var tmsForeground = false'],
    ['  fun stop() {', '  fun stop() {\n    tmsForeground = false'],
    ['    startForeground(mServiceId, notification)', '    startForeground(mServiceId, notification)\n    tmsForeground = true'],
    ['  //region private', `  fun dispatchGpsIngress(task: expo.modules.interfaces.taskManager.TaskInterface?) {
    if (tmsForeground && task != null) expo.modules.location.TmsGpsIngress.dispatch(this, task)
  }

  override fun onDestroy() {
    tmsForeground = false
    super.onDestroy()
  }

  //region private`]
  ] },
  { path: locationRoot + 'taskConsumers/LocationTaskConsumer.kt', edits: [
    ['    executeTaskWithLocationBundles(locationBundles) { jobService.jobFinished(params, false) }', `    if (mTask?.name == "tms-background-gps-task" && TmsGpsIngress.enabled(context)) {
      // Legacy job locations have no acquisition owner. Preserve them without relabelling.
      val saved = TmsGpsIngress.quarantineBundles(context, locationBundles)
      android.os.Handler(android.os.Looper.getMainLooper()).post { jobService.jobFinished(params, !saved) }
      return true
    }
    executeTaskWithLocationBundles(locationBundles) { jobService.jobFinished(params, false) }`],
    ['import expo.modules.location.AppForegroundedSingleton', 'import expo.modules.location.AppForegroundedSingleton\nimport expo.modules.location.TmsGpsIngress'],
    ['    val context = context.applicationContext\n    val data: MutableList<PersistableBundle> = ArrayList()', `    val context = context.applicationContext
    if (mTask?.name == "tms-background-gps-task" && TmsGpsIngress.enabled(context)) {
      // Journal commit precedes clearing memory and any JS handoff. No parallel job sender.
      if (TmsGpsIngress.store(context, mDeferredLocations)) {
        mLastReportedLocation = mDeferredLocations.lastOrNull()
        mDeferredDistance = 0.0
        mDeferredLocations.clear()
        mService?.dispatchGpsIngress(mTask)
      }
      return
    }
    val data: MutableList<PersistableBundle> = ArrayList()`]
  ] }
];
export function ingressSource(source: string, edits: string[][], remove = false) {
  return repairSource(source, edits, remove);
}
