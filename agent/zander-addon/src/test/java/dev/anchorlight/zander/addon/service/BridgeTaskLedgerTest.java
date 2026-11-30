package dev.anchorlight.zander.addon.service;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class BridgeTaskLedgerTest {

    @Test
    void rememberedTaskIsRecognisedWithItsOutcome() {
        BridgeTaskLedger ledger = new BridgeTaskLedger();
        assertTrue(ledger.outcome(7).isEmpty());

        ledger.record(7, true, null, 1_000L);
        ledger.record(8, false, "Unknown command", 1_000L);

        assertTrue(ledger.outcome(7).orElseThrow().success());
        assertFalse(ledger.outcome(8).orElseThrow().success());
        assertEquals("Unknown command", ledger.outcome(8).orElseThrow().reason());
    }

    @Test
    void keepsEntriesPastTheCronResetWindowThenPrunes() {
        BridgeTaskLedger ledger = new BridgeTaskLedger();
        ledger.record(1, true, null, 0L);

        // The web cron hands a stuck task out again after 10 to 25 minutes.
        ledger.prune(25L * 60 * 1000);
        assertTrue(ledger.outcome(1).isPresent());

        ledger.prune(BridgeTaskLedger.RETAIN_MILLIS + 1);
        assertTrue(ledger.outcome(1).isEmpty());
        assertEquals(0, ledger.size());
    }

    @Test
    void onlyTransientReportFailuresAreRetried() {
        assertTrue(BridgeService.shouldRetryReport(500));
        assertTrue(BridgeService.shouldRetryReport(503));
        assertTrue(BridgeService.shouldRetryReport(429));
        assertTrue(BridgeService.shouldRetryReport(408));
        assertFalse(BridgeService.shouldRetryReport(404));
        assertFalse(BridgeService.shouldRetryReport(401));
        assertFalse(BridgeService.shouldRetryReport(400));
    }
}
