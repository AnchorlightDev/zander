package dev.anchorlight.zander.velocity.model;

import com.google.gson.Gson;
import lombok.Builder;
import lombok.Getter;

@Builder
public class Filter {

    @Getter String content;
    // The web filter endpoint names the offender from this in staff alerts;
    // without it every alert said "Detected User: Unknown".
    @Getter String username;

    @Override
    public String toString() {
        return new Gson().toJson(this);
    }

}
