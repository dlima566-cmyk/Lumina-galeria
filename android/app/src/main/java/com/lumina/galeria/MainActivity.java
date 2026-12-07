package com.lumina.galeria;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Registra o plugin nativo LuminaMedia (MediaStore) antes de iniciar a bridge.
        registerPlugin(LuminaMediaPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
