package tw.tunnellane.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LaneAutoPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
