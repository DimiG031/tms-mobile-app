// Native candidate is installed only by the explicit TS patch CLI.
export const ingressKotlin = `package expo.modules.location

import android.content.Context
import android.location.Location
import android.os.Bundle
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import expo.modules.interfaces.taskManager.TaskInterface
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Local durable handoff only. Never performs HTTP or stores credentials. */
object TmsGpsIngress {
  private const val STORE = "tms_gps_ingress_v1"
  private var inFlightUntil = 0L
  private var attempt = 0L
  private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(STORE, Context.MODE_PRIVATE)
  private fun config(context: Context): JSONObject? {
    val raw = prefs(context).getString("config", null) ?: return null
    return JSONObject(raw)
  }
  @Synchronized fun enabled(context: Context): Boolean = config(context) != null

  @Synchronized fun configure(context: Context, value: String) {
    val edit = prefs(context).edit()
    if (value.isEmpty()) edit.remove("config") else {
      val next = JSONObject(value)
      for (key in listOf("owner", "tourId", "vehicleId", "generation")) require(next.getString(key).isNotEmpty())
      require(next.getLong("startedAt") > 0)
      next.getBoolean("committed")
      edit.putString("config", next.toString())
    }
    check(edit.commit()) { "GPS ingress configuration could not be saved" }
  }

  @Synchronized fun store(context: Context, locations: List<Location>): Boolean {
    return try {
      val cfg = config(context) ?: return false
      if (!cfg.getBoolean("committed")) return false
      val rows = JSONArray(prefs(context).getString("rows", "[]"))
      val existing = HashSet<String>()
      for (i in 0 until rows.length()) existing.add(rows.getJSONObject(i).getString("id"))
      for (location in locations) {
        // Never attribute a provider's older cached fix to a newly selected target.
        if (location.time < cfg.getLong("startedAt")) continue
        if (!location.latitude.isFinite() || !location.longitude.isFinite() || kotlin.math.abs(location.latitude) > 90 || kotlin.math.abs(location.longitude) > 180) {
          Log.w("TmsGpsBridge", "ingress.v1 invalid_fix")
          continue
        }
        val coords = JSONObject().put("latitude", location.latitude).put("longitude", location.longitude)
          .put("speed", if (location.hasSpeed() && location.speed.isFinite()) location.speed.toDouble() else JSONObject.NULL)
        val fix = JSONObject().put("timestamp", location.time).put("coords", coords)
        val identity = JSONArray().put(cfg.getString("generation")).put(fix)
        val id = MessageDigest.getInstance("SHA-256").digest(identity.toString().toByteArray(Charsets.UTF_8))
          .joinToString("") { "%02x".format(it.toInt() and 255) }
        if (existing.add(id)) rows.put(JSONObject().put("id", id).put("owner", cfg.getString("owner"))
          .put("tourId", cfg.getString("tourId")).put("vehicleId", cfg.getString("vehicleId"))
          .put("generation", cfg.getString("generation")).put("location", fix))
      }
      val saved = prefs(context).edit().putString("rows", rows.toString()).commit()
      if (saved) Log.i("TmsGpsBridge", "ingress.v1 stored")
      saved
    } catch (_: Exception) {
      Log.w("TmsGpsBridge", "ingress.v1 storage_failed")
      false
    }
  }

  @Synchronized fun quarantine(context: Context, raw: String): Boolean {
    return try {
      val batch = JSONArray(raw)
      val key = MessageDigest.getInstance("SHA-256").digest(batch.toString().toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it.toInt() and 255) }
      val legacy = JSONObject(prefs(context).getString("unattributed", "{}"))
      legacy.put(key, batch)
      val saved = prefs(context).edit().putString("unattributed", legacy.toString()).commit()
      if (saved) Log.i("TmsGpsBridge", "ingress.v1 legacy_preserved")
      saved
    } catch (_: Exception) { false }
  }

  fun quarantineBundles(context: Context, locations: List<Bundle>): Boolean {
    return try {
    fun json(bundle: Bundle): JSONObject {
      val result = JSONObject()
      for (key in bundle.keySet()) {
        val value = bundle.get(key)
        result.put(key, if (value is Bundle) json(value) else value ?: JSONObject.NULL)
      }
      return result
    }
    val batch = JSONArray()
    for (location in locations) batch.put(json(location))
    quarantine(context, batch.toString())
    } catch (_: Exception) { false }
  }

  @Synchronized fun acknowledge(context: Context, id: String, owner: String) {
    val rows = JSONArray(prefs(context).getString("rows", "[]"))
    val keep = JSONArray()
    for (i in 0 until rows.length()) {
      val row = rows.getJSONObject(i)
      if (row.getString("id") != id || row.getString("owner") != owner) keep.put(row)
    }
    check(prefs(context).edit().putString("rows", keep.toString()).commit()) { "GPS ingress acknowledgement could not be saved" }
    Log.i("TmsGpsBridge", "ingress.v1 acknowledged")
  }

  @Synchronized fun dispatch(context: Context, task: TaskInterface) {
    if (SystemClock.elapsedRealtime() < inFlightUntil) return
    val cfg = config(context) ?: return
    if (!cfg.getBoolean("committed")) return
    val rows = JSONArray(prefs(context).getString("rows", "[]"))
    val eligible = ArrayList<JSONObject>()
    for (i in 0 until rows.length()) {
      val row = rows.getJSONObject(i)
      if (row.getString("owner") == cfg.getString("owner")) eligible.add(row)
    }
    if (eligible.isEmpty()) return
    // Latest fix gets a turn alongside historical handoff; IDs never change on replay.
    val newest = eligible.maxByOrNull { it.getJSONObject("location").getLong("timestamp") } ?: return
    val batch = JSONArray().put(newest)
    for (row in eligible.filter { it !== newest }.take(19)) batch.put(row)
    val data = Bundle().apply { putString("tmsGpsIngress", batch.toString()) }
    val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    val wake = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tms:gps-ingress")
    wake.acquire(30000L)
    // Leave a cooldown after the 30-second wake timeout if JS never replies.
    inFlightUntil = SystemClock.elapsedRealtime() + 90000L
    val currentAttempt = ++attempt
    try {
      Log.i("TmsGpsBridge", "ingress.v1 dispatch")
      task.execute(data, null) {
        synchronized(this) { if (attempt == currentAttempt) inFlightUntil = 0L }
        if (wake.isHeld) wake.release()
      }
    } catch (error: Exception) {
      if (attempt == currentAttempt) inFlightUntil = 0L
      if (wake.isHeld) wake.release()
      // Journal is retained. Never fall back to a second HTTP sender.
      Log.w("TmsGpsBridge", "ingress.v1 dispatch_failed")
    }
  }
}
`;
