package app.sparsh.haptics

import android.content.Context
import android.content.res.Configuration
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.HandlerThread
import android.view.WindowManager
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlin.math.max
import kotlin.math.min

/**
 * The listening half of the table link: stream raw accelerometer samples to
 * the TypeScript engine, which does all the decoding.
 *
 * Samples are collected on a dedicated thread and sent to the WebView in
 * batches about every 100 ms as four parallel arrays (t in ms since the first
 * sample of the session, x/y/z in m/s^2 including gravity).
 */
@CapacitorPlugin(name = "SparshSense")
class SparshSensePlugin : Plugin() {

    /** One start..stop run. Owns its thread, its listener and its buffer. */
    private inner class Session(val thread: HandlerThread) : SensorEventListener {
        // Guards the buffer: filled on the sensor thread, final flush comes from stop().
        private val lock = Any()
        private var t = DoubleArray(BUFFER_SAMPLES)
        private var x = DoubleArray(BUFFER_SAMPLES)
        private var y = DoubleArray(BUFFER_SAMPLES)
        private var z = DoubleArray(BUFFER_SAMPLES)
        private var count = 0
        private var firstNs = -1L
        private var lastFlushNs = 0L
        private var closed = false

        override fun onSensorChanged(event: SensorEvent) {
            val v = event.values
            if (v.size < 3 || !v[0].isFinite() || !v[1].isFinite() || !v[2].isFinite()) return
            var batch: JSObject? = null
            synchronized(lock) {
                if (closed) return
                val ns = event.timestamp
                if (firstNs < 0) {
                    firstNs = ns
                    lastFlushNs = ns
                }
                t[count] = (ns - firstNs) / 1_000_000.0
                x[count] = v[0].toDouble()
                y[count] = v[1].toDouble()
                z[count] = v[2].toDouble()
                count++
                if (count == BUFFER_SAMPLES || ns - lastFlushNs >= FLUSH_NS) {
                    lastFlushNs = ns
                    batch = drain()
                }
            }
            batch?.let { notifyListeners("samples", it) }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

        /** Send what is left and drop any event that is still in flight. */
        fun close() {
            val batch: JSObject?
            synchronized(lock) {
                if (closed) return
                closed = true
                batch = drain()
            }
            batch?.let { notifyListeners("samples", it) }
        }

        // Call with the lock held.
        private fun drain(): JSObject? {
            if (count == 0) return null
            val ts = JSArray()
            val xs = JSArray()
            val ys = JSArray()
            val zs = JSArray()
            for (i in 0 until count) {
                ts.put(t[i])
                xs.put(x[i])
                ys.put(y[i])
                zs.put(z[i])
            }
            count = 0
            val out = JSObject()
            out.put("t", ts)
            out.put("x", xs)
            out.put("y", ys)
            out.put("z", zs)
            return out
        }
    }

    // start/stop arrive on the plugin thread, pause/destroy on the main thread.
    private val stateLock = Any()
    private var session: Session? = null
    private var awake = false

    private fun sensorManager(): SensorManager? =
        context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager

    private fun accelerometer(): Sensor? =
        sensorManager()?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)

    /**
     * Fastest period we may ask for. Apps targeting API 31+ without
     * HIGH_SAMPLING_RATE_SENSORS are limited to 200 Hz, and a debuggable build
     * that asks for more (SENSOR_DELAY_FASTEST is 0) gets a SecurityException.
     * So ask for an explicit period and never go below 5000 us.
     */
    private fun periodUs(sensor: Sensor): Int = max(sensor.minDelay, FASTEST_PERIOD_US)

    @PluginMethod
    fun info(call: PluginCall) {
        val sensor = accelerometer()
        val minDelayUs = sensor?.minDelay ?: 0
        val result = JSObject()
        result.put("available", sensor != null)
        result.put("name", sensor?.name ?: "")
        result.put("vendor", sensor?.vendor ?: "")
        result.put("minDelayUs", minDelayUs)
        // minDelay 0 means the sensor is not a streaming one, so no rate can be promised.
        result.put("maxHz", if (minDelayUs > 0) min(1_000_000.0 / minDelayUs, MAX_HZ) else 0.0)
        result.put("resolution", finite(sensor?.resolution))
        result.put("maxRange", finite(sensor?.maximumRange))
        call.resolve(result)
    }

    private fun finite(value: Float?): Double =
        if (value != null && value.isFinite()) value.toDouble() else 0.0

    @PluginMethod
    fun start(call: PluginCall) {
        synchronized(stateLock) {
            if (session != null) {
                // Already listening: one registration is enough.
                call.resolve()
                return
            }
            val manager = sensorManager()
            val sensor = accelerometer()
            if (manager == null || sensor == null) {
                call.reject("This device has no accelerometer")
                return
            }
            val thread = HandlerThread("SparshSense")
            thread.start()
            val next = Session(thread)
            val registered = try {
                manager.registerListener(next, sensor, periodUs(sensor), Handler(thread.looper))
            } catch (e: Exception) {
                thread.quitSafely()
                call.reject("Could not read the accelerometer: ${e.message}")
                return
            }
            if (!registered) {
                manager.unregisterListener(next)
                thread.quitSafely()
                call.reject("Could not read the accelerometer")
                return
            }
            session = next
        }
        keepScreenOn(true)
        call.resolve()
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        stopSensing()
        call.resolve()
    }

    private fun stopSensing() {
        val current: Session
        synchronized(stateLock) {
            current = session ?: return
            session = null
            sensorManager()?.unregisterListener(current)
        }
        current.close()
        current.thread.quitSafely()
        keepScreenOn(false)
    }

    /** The phone lies on the table untouched, so it must not go to sleep while listening. */
    private fun keepScreenOn(on: Boolean) {
        val act = activity ?: return
        act.runOnUiThread {
            if (on) {
                // A stop may have won the race to the UI thread; do not leave the flag behind.
                val wanted = synchronized(stateLock) { session != null || awake }
                if (wanted) act.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                val wanted = synchronized(stateLock) { session != null || awake }
                if (!wanted) act.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    /** Compass for the walking guide: rotation vector sensor, about 5 headings a second. */
    private val compass = object : SensorEventListener {
        private val matrix = FloatArray(9)
        private val angles = FloatArray(3)
        private var lastNs = 0L

        override fun onSensorChanged(event: SensorEvent) {
            if (event.timestamp - lastNs < 200_000_000L) return
            lastNs = event.timestamp
            SensorManager.getRotationMatrixFromVector(matrix, event.values)
            SensorManager.getOrientation(matrix, angles)
            val deg = (Math.toDegrees(angles[0].toDouble()) + 360.0) % 360.0
            val data = JSObject()
            data.put("deg", deg)
            data.put("accuracy", event.accuracy)
            notifyListeners("heading", data)
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }
    private var compassOn = false

    @PluginMethod
    fun startCompass(call: PluginCall) {
        val manager = sensorManager()
        val sensor = manager?.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
            ?: manager?.getDefaultSensor(Sensor.TYPE_GEOMAGNETIC_ROTATION_VECTOR)
        if (manager == null || sensor == null) {
            call.reject("This device has no compass")
            return
        }
        synchronized(stateLock) {
            if (!compassOn) {
                compassOn = manager.registerListener(compass, sensor, SensorManager.SENSOR_DELAY_UI)
            }
        }
        if (compassOn) call.resolve() else call.reject("Could not read the compass")
    }

    @PluginMethod
    fun stopCompass(call: PluginCall) {
        stopCompassNow()
        call.resolve()
    }

    private fun stopCompassNow() {
        synchronized(stateLock) {
            if (compassOn) sensorManager()?.unregisterListener(compass)
            compassOn = false
        }
    }

    /** The walking guide needs the screen on: the WebView stops GPS updates when it sleeps. */
    @PluginMethod
    fun keepAwake(call: PluginCall) {
        val on = call.getBoolean("on", false) ?: false
        synchronized(stateLock) { awake = on }
        keepScreenOn(on)
        call.resolve()
    }

    /** Sensors are a foreground thing: stop when the app leaves the screen. */
    /** Whether the phone is in dark mode. */
    @PluginMethod
    fun theme(call: PluginCall) {
        call.resolve(JSObject().put("dark", isNight(context.resources.configuration)))
    }

    private fun isNight(config: Configuration): Boolean =
        (config.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    override fun handleOnConfigurationChanged(newConfig: Configuration) {
        super.handleOnConfigurationChanged(newConfig)
        notifyListeners("theme", JSObject().put("dark", isNight(newConfig)))
    }

    override fun handleOnPause() {
        stopSensing()
        stopCompassNow()
        super.handleOnPause()
    }

    override fun handleOnDestroy() {
        stopSensing()
        stopCompassNow()
        super.handleOnDestroy()
    }

    companion object {
        private const val MAX_HZ = 800.0
        // Ask for up to 800 Hz; the HAL picks the nearest rate it supports.
        private const val FASTEST_PERIOD_US = 1_250
        private const val FLUSH_NS = 100_000_000L
        // 100 ms at 200 Hz is 20 samples; the rest is headroom for bursts.
        private const val BUFFER_SAMPLES = 256
    }
}
