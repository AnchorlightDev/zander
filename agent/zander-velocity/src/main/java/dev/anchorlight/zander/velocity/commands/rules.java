package dev.anchorlight.zander.velocity.commands;

import com.jayway.jsonpath.JsonPath;
import java.time.Duration;
import com.velocitypowered.api.command.CommandSource;
import com.velocitypowered.api.command.SimpleCommand;
import dev.dejvokep.boostedyaml.route.Route;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import dev.anchorlight.zander.velocity.ZanderVelocityMain;

public class rules implements SimpleCommand {
    @Override
    public void execute(final Invocation invocation) {
        CommandSource source = invocation.source();
        String BaseAPIURL = ZanderVelocityMain.getConfig().getString(Route.from("BaseAPIURL"));
        String APIKey = ZanderVelocityMain.getConfig().getString(Route.from("APIKey"));

        ZanderVelocityMain.getProxy().getScheduler().buildTask(ZanderVelocityMain.getInstance(), () -> {
            try {
                Request req = Request.builder()
                        .setURL(BaseAPIURL + "/web/configuration")
                        .setMethod(Request.Method.GET)
                        .addHeader("x-access-token", APIKey)
                        .setTimeout(Duration.ofSeconds(10))
                        .build();

                Response res = req.execute();
                String json = res.getBody();
                String siteAddress = JsonPath.read(json, "$.data.siteAddress");

                Component message = Component.text("Please read and abide by the rules which you can find on our website here: " + siteAddress + "/rules")
                        .color(NamedTextColor.RED);
                message = message.clickEvent(ClickEvent.openUrl(siteAddress + "/rules"));
                source.sendMessage(message);
            } catch (Exception e) {
                Component builder = Component.text("An error has occurred. Is the API down?").color(NamedTextColor.RED);
                source.sendMessage(builder);
                ZanderVelocityMain.getLogger().error("Error fetching rules URL", e);
            }
        }).schedule();
    }
}
