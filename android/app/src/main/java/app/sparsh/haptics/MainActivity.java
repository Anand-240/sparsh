package app.sparsh.haptics;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must be registered before the bridge starts.
        registerPlugin(SparshHapticsPlugin.class);
        registerPlugin(SparshSensePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
