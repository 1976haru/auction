package com.haru.auctionagent;

import android.content.Context;
import android.print.PrintAttributes;
import android.print.PrintManager;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 지금 화면을 안드로이드 인쇄 창으로 보낸다. 인쇄 창에서 PDF로 저장할 수 있다. */
@CapacitorPlugin(name = "Paper")
public class PaperPlugin extends Plugin {

    @PluginMethod
    public void print(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                PrintManager manager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                String name = "auction-report";
                manager.print(name, getBridge().getWebView().createPrintDocumentAdapter(name), new PrintAttributes.Builder().build());
                call.resolve();
            } catch (RuntimeException e) {
                call.reject("print failed", e);
            }
        });
    }
}
