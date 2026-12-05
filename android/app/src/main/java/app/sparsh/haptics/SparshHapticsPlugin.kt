package app.sparsh.haptics

import android.content.Context
import android.media.AudioAttributes
import android.os.BatteryManager
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * The whole native side of Sparsh: play a waveform the TypeScript engine has
 * already compiled, and tell the engine what this phone's motor can do.
 *
 * The plugin makes no decisions about meaning. It receives two arrays of equal
 * length, a duration in ms and a strength 0..255 per step (0 means "motor
 * off"), checks them, and hands them to VibrationEffect.createWaveform.
 */
@CapacitorPlugin(name = "SparshHaptics")
class SparshHapticsPlugin : Plugin() {

    private fun vibrator(): Vibrator? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }

    private fun hasAmplitudeControl(v: Vibrator): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && v.hasAmplitudeControl()

    @PluginMethod
    fun capabilities(call: PluginCall) {
        val v = vibrator()
        val has = v?.hasVibrator() == true
        val result = JSObject()
        result.put("hasVibrator", has)
        result.put("hasAmplitudeControl", has && hasAmplitudeControl(v!!))
        result.put("manufacturer", Build.MANUFACTURER ?: "")
        result.put("model", Build.MODEL ?: "")
        result.put("sdk", Build.VERSION.SDK_INT)
        call.resolve(result)
    }

    @PluginMethod
    fun play(call: PluginCall) {
        val v = vibrator()
        if (v == null || !v.hasVibrator()) {
            call.reject("This device has no vibrator")
            return
        }
        val timingsIn: JSArray? = call.getArray("timings")
        val amplitudesIn: JSArray? = call.getArray("amplitudes")
        if (timingsIn == null || amplitudesIn == null) {
            call.reject("timings and amplitudes are required")
            return
        }
        val n = timingsIn.length()
        if (n == 0 || n != amplitudesIn.length() || n > MAX_STEPS) {
            call.reject("timings and amplitudes must have the same length, 1 to $MAX_STEPS")
            return
        }

        val amplitudeControl = hasAmplitudeControl(v)
        val timings = LongArray(n)
        val amplitudes = IntArray(n)
        var total = 0L
        for (i in 0 until n) {
            val ms = timingsIn.optDouble(i, -1.0)
            val amp = amplitudesIn.optDouble(i, -1.0)
            if (ms.isNaN() || ms < 0 || ms > MAX_STEP_MS || amp.isNaN() || amp < 0 || amp > 255) {
                call.reject("Step $i is out of range")
                return
            }
            timings[i] = Math.round(ms)
            // Without amplitude control any non-zero strength plays at full power anyway.
            // Saying so explicitly keeps behaviour identical across phones.
            amplitudes[i] = when {
                amp < 1 -> 0
                amplitudeControl -> Math.round(amp).toInt().coerceIn(1, 255)
                else -> 255
            }
            total += timings[i]
        }
        if (total > MAX_TOTAL_MS) {
            call.reject("Pattern is longer than ${MAX_TOTAL_MS / 1000} seconds")
            return
        }

        try {
            v.cancel()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val effect = VibrationEffect.createWaveform(timings, amplitudes, -1)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    // Alarm usage: still plays when the phone is on silent or do-not-disturb,
                    // which is exactly when a user wants touch instead of sound.
                    v.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM))
                } else {
                    @Suppress("DEPRECATION")
                    v.vibrate(effect, alarmAudioAttributes())
                }
            } else {
                // Android 7: no amplitudes. The old API wants off, on, off, on...
                val legacy = LongArray(n + 1)
                legacy[0] = 0
                for (i in 0 until n) legacy[i + 1] = timings[i]
                @Suppress("DEPRECATION")
                v.vibrate(legacy, -1, alarmAudioAttributes())
            }
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not vibrate: ${e.message}")
        }
    }

    private fun alarmAudioAttributes(): AudioAttributes =
        AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

    @PluginMethod
    fun cancel(call: PluginCall) {
        vibrator()?.cancel()
        call.resolve()
    }

    @PluginMethod
    fun battery(call: PluginCall) {
        val manager = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val level = manager?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
        val result = JSObject()
        result.put("level", level)
        call.resolve(result)
    }

    /** Stop the motor when the app leaves the screen. */
    override fun handleOnPause() {
        vibrator()?.cancel()
        super.handleOnPause()
    }

    companion object {
        private const val MAX_STEPS = 400
        private const val MAX_STEP_MS = 5_000.0
        private const val MAX_TOTAL_MS = 60_000L
    }
}
